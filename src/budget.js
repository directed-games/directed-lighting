// Per-pass WebGPU timestamp profiler and GPU-budgeted independent pass scaler:
// - Measures GPU duration per major lighting pass (`shadow`, `prepass`, `scene`, `ao`, `gi`,
//   `reflections`, `volumetrics`, `post`, `compute`) using Three.js r187 `trackTimestamp` +
//   `resolveTimestampsAsync()` when supported.
// - Scales expensive lighting passes independently (`volumetrics` -> `gi` -> `reflections` -> `ao` -> `renderScale`)
//   to hold a host-defined GPU lighting budget (`budgetMs`).
// - Preserves full render resolution during CPU-only physics/gameplay spikes whenever GPU lighting time
//   stays within budget.
import * as THREE from 'three/webgpu';
import { applyMipBias } from './upscale.js';
import { prewarmPipelines } from './warmup.js';
import { defaultContext } from './context.js';

export const PASS_BUCKETS = ['shadow', 'prepass', 'scene', 'ao', 'gi', 'reflections', 'volumetrics', 'post', 'compute'];

export const LIGHTING_BUDGET_DEFAULTS = {
  budgetMs: 8.0, // host GPU lighting budget in milliseconds (e.g. 6–8 ms on a 60 fps frame)
  minScale: 0.5,
  maxScale: 1.0,
  stepDown: 0.05,
  stepUp: 0.02,
  windowSize: 20,
  cooldownMs: 500,
  highWaterRatio: 1.08,
  lowWaterRatio: 0.78,
  fallbackToCpu: true,
};

/** Computes the exact p-th percentile (`p` in `[0, 1]`) of a numeric array. */
export function percentile(values, p) {
  if (!values || !values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

function classifyRenderPass(scene, camera, renderTarget) {
  const sName = String((scene && scene.name) || '').toLowerCase();
  const cName = String((camera && camera.name) || '').toLowerCase();
  const rtName = String((renderTarget && renderTarget.texture && renderTarget.texture.name) || (renderTarget && renderTarget.name) || '').toLowerCase();
  const combined = `${sName} ${cName} ${rtName}`;

  if (combined.includes('shadow') || combined.includes('csm') || (camera && camera.isOrthographicCamera && !sName && !renderTarget)) return 'shadow';
  if (combined.includes('occlusion') || combined.includes('prepass')) return 'prepass';
  if (combined.includes('gtao') || combined.includes('ao') || combined.includes('sss')) return 'ao';
  if (combined.includes('ssgi') || combined.includes('vxgi')) return 'gi';
  if (combined.includes('ssr') || combined.includes('denoise') || combined.includes('reflect') || combined.includes('mirror')) return 'reflections';
  if (combined.includes('volum') || combined.includes('froxel') || combined.includes('godray')) return 'volumetrics';
  if (combined.includes('bloom') || combined.includes('traa') || combined.includes('taau') || combined.includes('exposuremeter') || combined.includes('fsr') || combined.includes('smaa') || combined.includes('fxaa') || combined.includes('dof') || combined.includes('lensflare') || !renderTarget) return 'post';
  return 'scene';
}

function classifyComputePass(computeNode) {
  const name = String((computeNode && computeNode.name) || '').toLowerCase();
  if (name.includes('froxel') || name.includes('volum')) return 'volumetrics';
  if (name.includes('vxgi') || name.includes('gi')) return 'gi';
  if (name.includes('exposuremeter') || name.includes('meter')) return 'post';
  return 'compute';
}

function zeroPasses() {
  return Object.fromEntries(PASS_BUCKETS.map((k) => [k, 0]));
}

/**
 * Lightweight per-pass WebGPU GPU timestamp profiler built on Three.js r187 `InspectorBase` hooks
 * and `renderer.resolveTimestampsAsync()`. Safely wraps any pre-existing `renderer.inspector` and
 * restores everything cleanly on `dispose()`.
 */
export function createGPUProfiler(renderer, {
  historySize = 180,
  ledger = null,
} = {}) {
  const backend = renderer && renderer.backend;
  const supported = !!(backend && (backend.hasTimestamp || (backend.device && backend.device.features && backend.device.features.has('timestamp-query'))));
  if (supported && backend) {
    if (ledger) ledger.set(backend, 'trackTimestamp', true);
    else backend.trackTimestamp = true;
  }

  const pendingRender = [];
  const pendingCompute = [];
  const cpuHistory = [];
  const gpuHistory = [];
  const smoothedPasses = zeroPasses();
  let lastPasses = zeroPasses();
  let lastGpuMs = 0;
  let lastCpuMs = 0;
  let resolvedSamples = 0;
  let inFlight = false;
  let disposed = false;

  const prevInspector = renderer ? renderer.inspector : null;
  let installed = false;

  if (renderer && supported) {
    const Base = typeof THREE.InspectorBase === 'function' ? THREE.InspectorBase : Object;
    class LightingPassProfiler extends Base {
      begin() {
        if (prevInspector && typeof prevInspector.begin === 'function') prevInspector.begin();
      }
      finish() {
        if (prevInspector && typeof prevInspector.finish === 'function') prevInspector.finish();
      }
      beginRender(uid, scene, camera, renderTarget) {
        if (uid) pendingRender.push({ uid, bucket: classifyRenderPass(scene, camera, renderTarget) });
        if (prevInspector && typeof prevInspector.beginRender === 'function') prevInspector.beginRender(uid, scene, camera, renderTarget);
      }
      finishRender() {
        if (prevInspector && typeof prevInspector.finishRender === 'function') prevInspector.finishRender();
      }
      beginCompute(uid, computeNode) {
        if (uid) pendingCompute.push({ uid, bucket: classifyComputePass(computeNode) });
        if (prevInspector && typeof prevInspector.beginCompute === 'function') prevInspector.beginCompute(uid, computeNode);
      }
      finishCompute() {
        if (prevInspector && typeof prevInspector.finishCompute === 'function') prevInspector.finishCompute();
      }
      setRenderer(r) {
        if (super.setRenderer) super.setRenderer(r);
        if (prevInspector && typeof prevInspector.setRenderer === 'function') prevInspector.setRenderer(r);
      }
    }
    const hook = new LightingPassProfiler();
    if (ledger) ledger.set(renderer, 'inspector', hook);
    else renderer.inspector = hook;
    installed = true;
  }

  function pushLimited(arr, v) {
    if (!(v >= 0 && Number.isFinite(v))) return;
    arr.push(v);
    if (arr.length > historySize) arr.shift();
  }

  function recordCpuFrame(cpuMs) {
    lastCpuMs = cpuMs;
    pushLimited(cpuHistory, cpuMs);
  }

  function recordManualSample({ gpuMs, cpuMs = null, passes = null } = {}) {
    if (cpuMs != null) recordCpuFrame(cpuMs);
    if (gpuMs != null && Number.isFinite(gpuMs)) {
      lastGpuMs = gpuMs;
      pushLimited(gpuHistory, gpuMs);
      resolvedSamples++;
    }
    if (passes) {
      lastPasses = { ...zeroPasses(), ...passes };
      for (const k of PASS_BUCKETS) {
        smoothedPasses[k] = resolvedSamples <= 1 ? lastPasses[k] : smoothedPasses[k] * 0.8 + lastPasses[k] * 0.2;
      }
    }
  }

  async function resolveAsync() {
    if (disposed || !supported || inFlight || !renderer || typeof renderer.resolveTimestampsAsync !== 'function') {
      return lastGpuMs;
    }
    inFlight = true;
    const renderBatch = pendingRender.splice(0, pendingRender.length);
    const computeBatch = pendingCompute.splice(0, pendingCompute.length);
    try {
      const renderTotal = await renderer.resolveTimestampsAsync('render').catch(() => 0);
      const computeTotal = await renderer.resolveTimestampsAsync('compute').catch(() => 0);
      const framePasses = zeroPasses();
      let bucketSum = 0;

      for (const entry of renderBatch) {
        if (backend.hasTimestampQuery && backend.hasTimestampQuery(entry.uid)) {
          const ms = backend.getTimestamp(entry.uid);
          if (ms > 0 && Number.isFinite(ms)) {
            framePasses[entry.bucket] += ms;
            bucketSum += ms;
          }
        }
      }
      for (const entry of computeBatch) {
        if (backend.hasTimestampQuery && backend.hasTimestampQuery(entry.uid)) {
          const ms = backend.getTimestamp(entry.uid);
          if (ms > 0 && Number.isFinite(ms)) {
            framePasses[entry.bucket] += ms;
            bucketSum += ms;
          }
        }
      }

      const totalGpu = bucketSum > 0 ? bucketSum : Math.max(0, (renderTotal || 0) + (computeTotal || 0));
      if (totalGpu > 0 && Number.isFinite(totalGpu)) {
        if (bucketSum <= 0) {
          framePasses.scene = renderTotal || 0;
          framePasses.compute = computeTotal || 0;
        }
        recordManualSample({ gpuMs: totalGpu, passes: framePasses });
      }
    } finally {
      inFlight = false;
    }
    return lastGpuMs;
  }

  const round2 = (n) => Math.round((n || 0) * 100) / 100;

  return {
    get supported() { return supported; },
    get samples() { return resolvedSamples; },
    get lastGpuMs() { return lastGpuMs; },
    get lastCpuMs() { return lastCpuMs; },
    get passes() { return Object.fromEntries(PASS_BUCKETS.map((k) => [k, round2(smoothedPasses[k])])); },
    get lastPasses() { return Object.fromEntries(PASS_BUCKETS.map((k) => [k, round2(lastPasses[k])])); },
    recordCpuFrame,
    recordManualSample,
    resolveAsync,
    /** Triggers a non-blocking async timestamp resolution pass at the end of a rendered frame. */
    tick() {
      if (supported && !inFlight && !disposed) resolveAsync();
    },
    stats() {
      return {
        supported,
        samples: resolvedSamples,
        gpuMs: round2(lastGpuMs),
        cpuMs: round2(lastCpuMs),
        p50FrameMs: round2(percentile(cpuHistory, 0.5)),
        p90FrameMs: round2(percentile(cpuHistory, 0.9)),
        p99FrameMs: round2(percentile(cpuHistory, 0.99)),
        p50GpuMs: round2(percentile(gpuHistory, 0.5)),
        p90GpuMs: round2(percentile(gpuHistory, 0.9)),
        p99GpuMs: round2(percentile(gpuHistory, 0.99)),
        passes: Object.fromEntries(PASS_BUCKETS.map((k) => [k, round2(smoothedPasses[k])])),
      };
    },
    reset() {
      cpuHistory.length = 0;
      gpuHistory.length = 0;
      pendingRender.length = 0;
      pendingCompute.length = 0;
      lastPasses = zeroPasses();
      for (const k of PASS_BUCKETS) smoothedPasses[k] = 0;
      lastGpuMs = 0;
      resolvedSamples = 0;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (installed && renderer && !ledger) {
        renderer.inspector = prevInspector;
      }
      pendingRender.length = 0;
      pendingCompute.length = 0;
    },
  };
}

/**
 * Host GPU Lighting Budget Controller:
 * Enforces a host-specified GPU lighting budget (`budgetMs`) by scaling expensive secondary passes
 * independently (`volumetrics` -> `gi` -> `reflections` -> `ao`) BEFORE reducing primary viewport
 * `renderScale`. When GPU timing is present (`profiler.supported` or `gpuMs` supplied), CPU-only
 * gameplay/physics spikes are completely ignored so render resolution stays crisp.
 */
export function createLightingBudget({
  post = null,
  renderer = null,
  profiler = null,
  budgetMs = LIGHTING_BUDGET_DEFAULTS.budgetMs,
  minScale = LIGHTING_BUDGET_DEFAULTS.minScale,
  maxScale = LIGHTING_BUDGET_DEFAULTS.maxScale,
  stepDown = LIGHTING_BUDGET_DEFAULTS.stepDown,
  stepUp = LIGHTING_BUDGET_DEFAULTS.stepUp,
  windowSize = LIGHTING_BUDGET_DEFAULTS.windowSize,
  cooldownMs = LIGHTING_BUDGET_DEFAULTS.cooldownMs,
  highWaterRatio = LIGHTING_BUDGET_DEFAULTS.highWaterRatio,
  lowWaterRatio = LIGHTING_BUDGET_DEFAULTS.lowWaterRatio,
  fallbackToCpu = LIGHTING_BUDGET_DEFAULTS.fallbackToCpu,
  enabled = false,
  onAdjust = null,
  context: ctx = defaultContext,
  ledger = null,
} = {}) {
  const ownsProfiler = !profiler;
  const activeProfiler = profiler || createGPUProfiler(renderer || null, { ledger });

  let isEnabled = !!enabled;
  let targetBudgetMs = Math.max(1.0, budgetMs);
  let lastAdjust = -Infinity;
  let adjustments = 0;
  const gpuWindow = [];

  const getPost = () => (typeof post === 'function' ? post() : post);

  // Independent per-pass scale ladders (index 0 = full authored quality, higher = cheaper)
  const passState = {
    volumetrics: { steps: [0.5, 0.35, 0.25], index: 0 },
    gi: { steps: [1.0, 0.65, 0.5, 0.35], index: 0 },
    reflections: { steps: [1.0, 0.65, 0.5, 0.35], index: 0 },
    ao: { steps: [1.0, 0.65, 0.5, 0.35], index: 0 },
  };
  let renderScale = (() => {
    const p = getPost();
    return p && p.upscale && p.upscale.scale ? Math.min(maxScale, Math.max(minScale, p.upscale.scale)) : maxScale;
  })();

  function passAvailable(name) {
    const p = getPost();
    if (!p) return false;
    if (name === 'volumetrics') return !!(p.volumetricFog && p.volumetricFog.volPass);
    if (name === 'gi') return !!(p.ssgi || p.vxgi);
    if (name === 'reflections') return !!p.ssr;
    if (name === 'ao') return !!p.ao;
    return false;
  }

  function applyPassScale(name) {
    const p = getPost();
    if (!p) return false;
    const st = passState[name];
    const val = st.steps[st.index];
    if (name === 'volumetrics' && p.volumetricFog && p.volumetricFog.volPass) {
      p.volumetricFog.volPass.setResolutionScale(val * renderScale);
      return true;
    }
    if (name === 'gi') {
      if (p.ssgi) { p.ssgi.resolutionScale = val * renderScale; return true; }
      if (p.vxgi && p.vxgi.coneCount) {
        const cones = [4, 3, 2, 2][st.index] ?? 2;
        p.vxgi.coneCount.value = cones;
        return true;
      }
    }
    if (name === 'reflections' && p.ssr) {
      p.ssr.resolutionScale = val * renderScale;
      return true;
    }
    if (name === 'ao' && p.ao) {
      p.ao.resolutionScale = val * renderScale;
      return true;
    }
    return false;
  }

  function applyRenderScale(nextScale) {
    const clamped = Math.round(Math.min(maxScale, Math.max(minScale, nextScale)) * 100) / 100;
    if (Math.abs(clamped - renderScale) < 1e-4) return false;
    renderScale = clamped;
    const p = getPost();
    if (p && p.scenePass && typeof p.scenePass.setResolutionScale === 'function') {
      p.scenePass.setResolutionScale(renderScale);
    }
    if (p && p.upscale) p.upscale.scale = renderScale;
    if (renderer) applyMipBias(renderer, renderScale, { context: ctx, ledger });
    return true;
  }

  const SCALE_DOWN_ORDER = ['volumetrics', 'gi', 'reflections', 'ao'];

  function stepDownOne() {
    for (const name of SCALE_DOWN_ORDER) {
      if (!passAvailable(name)) continue;
      const st = passState[name];
      if (st.index < st.steps.length - 1) {
        st.index++;
        if (applyPassScale(name)) return { target: name, value: st.steps[st.index] };
      }
    }
    if (renderScale > minScale) {
      const prev = renderScale;
      if (applyRenderScale(renderScale - stepDown)) return { target: 'renderScale', value: renderScale, prev };
    }
    return null;
  }

  function stepUpOne() {
    // Recover primary render sharpness first, then secondary passes in reverse priority order
    if (renderScale < maxScale) {
      const prev = renderScale;
      if (applyRenderScale(renderScale + stepUp)) return { target: 'renderScale', value: renderScale, prev };
    }
    for (let i = SCALE_DOWN_ORDER.length - 1; i >= 0; i--) {
      const name = SCALE_DOWN_ORDER[i];
      if (!passAvailable(name)) continue;
      const st = passState[name];
      if (st.index > 0) {
        st.index--;
        if (applyPassScale(name)) return { target: name, value: st.steps[st.index] };
      }
    }
    return null;
  }

  function currentScales() {
    return {
      renderScale,
      volumetrics: passState.volumetrics.steps[passState.volumetrics.index],
      gi: passState.gi.steps[passState.gi.index],
      reflections: passState.reflections.steps[passState.reflections.index],
      ao: passState.ao.steps[passState.ao.index],
    };
  }

  return {
    profiler: activeProfiler,
    get enabled() { return isEnabled; },
    setEnabled(on) {
      isEnabled = !!on;
      gpuWindow.length = 0;
    },
    get budgetMs() { return targetBudgetMs; },
    setBudgetMs(ms) {
      targetBudgetMs = Math.max(1.0, +ms || LIGHTING_BUDGET_DEFAULTS.budgetMs);
      gpuWindow.length = 0;
    },
    get scale() { return renderScale; },
    get scales() { return currentScales(); },
    get adjustments() { return adjustments; },

    /** Warms shaders and compute pipelines before gameplay and clears startup spikes from budget history. */
    async prewarm(scene, camera, opts = {}) {
      const res = await prewarmPipelines(renderer, scene, camera, opts);
      gpuWindow.length = 0;
      if (activeProfiler) activeProfiler.reset();
      return res;
    },

    /**
     * Feeds one frame's CPU wall-clock duration (`cpuMs`) and optional explicit GPU lighting time (`gpuMs`).
     * When GPU timestamps are available (via `gpuMs` or `profiler`), CPU-only physics spikes are ignored
     * so resolution is preserved whenever GPU lighting stays inside `budgetMs`.
     */
    sample({ cpuMs = 0, gpuMs = null, nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) } = {}) {
      if (activeProfiler && cpuMs > 0) activeProfiler.recordCpuFrame(cpuMs);
      if (!isEnabled) return currentScales();

      let measuredMs = null;
      let usingGpu = false;
      if (gpuMs != null && gpuMs > 0 && Number.isFinite(gpuMs)) {
        measuredMs = gpuMs;
        usingGpu = true;
      } else if (activeProfiler && activeProfiler.supported && activeProfiler.samples > 0) {
        measuredMs = activeProfiler.lastGpuMs;
        usingGpu = true;
      } else if (fallbackToCpu && cpuMs > 0 && cpuMs < 500) {
        measuredMs = cpuMs;
      }

      if (measuredMs == null || !(measuredMs > 0)) return currentScales();
      gpuWindow.push(measuredMs);
      if (gpuWindow.length > windowSize) gpuWindow.shift();
      if (gpuWindow.length < Math.min(windowSize, 6)) return currentScales();
      if (nowMs - lastAdjust < cooldownMs) return currentScales();

      const avg = gpuWindow.reduce((s, v) => s + v, 0) / gpuWindow.length;
      const p90 = percentile(gpuWindow, 0.9);
      const metric = avg * 0.65 + p90 * 0.35;

      let change = null;
      if (metric > targetBudgetMs * highWaterRatio) {
        change = stepDownOne();
      } else if (metric < targetBudgetMs * lowWaterRatio) {
        change = stepUpOne();
      }

      if (change) {
        adjustments++;
        lastAdjust = nowMs;
        gpuWindow.length = 0;
        if (onAdjust) onAdjust({ ...change, metric, budgetMs: targetBudgetMs, usingGpu, scales: currentScales() });
      }
      return currentScales();
    },

    /** Produces a complete benchmark snapshot suitable for publishing quality vs. cost comparisons. */
    report({ sceneId = null, preset = null, quality = null } = {}) {
      const pStats = activeProfiler ? activeProfiler.stats() : {
        supported: false, samples: 0, gpuMs: 0, cpuMs: 0,
        p50FrameMs: 0, p90FrameMs: 0, p99FrameMs: 0, p50GpuMs: 0, p90GpuMs: 0, p99GpuMs: 0,
        passes: zeroPasses(),
      };
      const backend = renderer && renderer.backend;
      const adapterInfo = (backend && backend.device && backend.device.adapterInfo)
        || (backend && backend.adapter && backend.adapter.info)
        || null;
      const canvas = renderer && renderer.domElement;
      return {
        sceneId,
        preset,
        quality,
        backend: backend && backend.isWebGPUBackend ? 'webgpu' : 'webgl2',
        hardware: adapterInfo
          ? { vendor: adapterInfo.vendor || '', architecture: adapterInfo.architecture || '', device: adapterInfo.device || '', description: adapterInfo.description || '' }
          : null,
        resolution: canvas ? { width: canvas.width, height: canvas.height, pixelRatio: typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1 } : null,
        budgetMs: targetBudgetMs,
        enabled: isEnabled,
        gpuTimingSupported: pStats.supported,
        gpuMs: pStats.gpuMs,
        cpuMs: pStats.cpuMs,
        p50FrameMs: pStats.p50FrameMs,
        p90FrameMs: pStats.p90FrameMs,
        p99FrameMs: pStats.p99FrameMs,
        p99GpuMs: pStats.p99GpuMs,
        passes: pStats.passes,
        scales: currentScales(),
        adjustments,
      };
    },

    dispose() {
      if (ownsProfiler && activeProfiler) activeProfiler.dispose();
    },
  };
}
