import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { vec4 } from 'three/tsl';
import {
  createSceneExposureMeter,
  EXPOSURE_METER_DEFAULTS,
  createGPUProfiler,
  createLightingBudget,
  PASS_BUCKETS,
  percentile,
  createAutoScaler,
  createLightingVolumes,
  createReflectionProbe,
  createReflectionProbeManager,
} from '../src/index.js';
import { makeTestRig } from './helpers/rig.js';

describe('Section 2: local bounce probes, reflection probes, and volume overrides in rig', () => {
  it('wires diffuse probe grids, reflection probes, and volume envIntensity/indirectTint into rig cleanly', () => {
    const { rig, scene, camera } = makeTestRig({
      preset: 'low',
      volumes: [
        {
          id: 'dim-room',
          box: [-4, 0, -4, 4, 4, 4],
          fade: 2,
          exposure: 1.15,
          envIntensity: 0.2,
          indirectTint: '#ffcaa0',
          indirectIntensity: 1.4,
        },
      ],
      probes: [{ size: [8, 4, 8], resolution: [4, 2, 4], center: [0, 2, 0] }],
      reflectionProbes: [{ id: 'room-refl', boxMin: [-4, 0, -4], boxMax: [4, 4, 4], priority: 5 }],
    });

    expect(rig.probes.length).toBe(1);
    expect(rig.owned.has(rig.probes[0])).toBe(true);
    expect(rig.reflectionProbes.probes.length).toBe(1);

    // Move camera inside the room volume and update
    camera.position.set(0, 1.6, 0);
    rig.update(1 / 60);
    expect(scene.environmentIntensity).toBeCloseTo(0.2, 4);
    expect(rig.ctx.probeTint.value.r).toBeGreaterThan(rig.ctx.probeTint.value.b);

    // Coexist guarantee: setEnabled(false) restores scene.environmentIntensity and hides owned probe grid
    rig.setEnabled(false);
    expect(rig.probes[0].visible).toBe(false);

    // Local reflection probe selection for an indoor glossy object while camera is outdoors
    camera.position.set(0, 2, 15);
    const sel = rig.selectReflectionAt({ x: 1, y: 1.5, z: -1 });
    expect(sel.primary?.id).toBe('room-refl');
    expect(sel.primaryWeight).toBeCloseTo(1, 4);

    // Explicit opt-in bindObject binds local probe texture without touching unrelated game meshes
    const chrome = new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial({ metalness: 1, roughness: 0.05 }));
    chrome.position.set(1, 1.5, -1);
    chrome.updateMatrixWorld(true);
    rig.reflectionProbes.bindObject(chrome);
    expect(chrome.material.envMap).toBe(rig.reflectionProbes.probes[0].texture);

    rig.dispose();
  });

  it('interpolates indirectTint and indirectIntensity smoothly across LightingZone transitions', () => {
    const vols = createLightingVolumes({
      zones: [
        { id: 'room', box: [-2, 0, -2, 2, 4, 2], fade: 4, falloffMode: 'linear', indirectIntensity: 2.0, indirectTint: '#ff8040' },
      ],
    });
    const out = vols.sample({ x: 4, y: 1, z: 0 }); // 2m outside -> w = 0.5
    expect(out.indirectIntensity).toBeCloseTo(1.5, 4);
    expect(out.indirectTint).not.toBe('#ffffff');
  });
});

describe('Section 3: GPU scene exposure metering before tone mapping', () => {
  it('exposes center weighting, limits, separate light/dark speeds, cut reset, and compute nodes on WebGPU', async () => {
    const webgpuRenderer = {
      backend: { isWebGPUBackend: true, device: { createComputePipeline() {} } },
      async getArrayBufferAsync() {
        return new Float32Array([1.45, 1.6, 0.15, 12]).buffer;
      },
    };
    const meter = createSceneExposureMeter(vec4(0.5, 0.5, 0.5, 1), webgpuRenderer, {
      enabled: true,
      centerWeight: 0.7,
      minGain: 0.3,
      maxGain: 3.5,
      speedUp: 3.5,
      speedDown: 0.9,
    });
    expect(meter.supported).toBe(true);
    expect(meter.computeNodes.length).toBe(2);
    expect(meter.enabled).toBe(true);
    expect(meter.centerWeight).toBeCloseTo(0.7, 4);
    expect(meter.minGain).toBeCloseTo(0.3, 4);
    expect(meter.maxGain).toBeCloseTo(3.5, 4);
    expect(meter.speedUp).toBeCloseTo(3.5, 4);
    expect(meter.speedDown).toBeCloseTo(0.9, 4);

    meter.setCenterWeight(0.9);
    meter.setLimits(0.4, 2.8);
    meter.setAdaptationSpeeds(4.0, 1.2);
    expect(meter.centerWeight).toBeCloseTo(0.9, 4);
    expect(meter.minGain).toBeCloseTo(0.4, 4);
    expect(meter.maxGain).toBeCloseTo(2.8, 4);
    expect(meter.speedUp).toBeCloseTo(4.0, 4);
    expect(meter.speedDown).toBeCloseTo(1.2, 4);

    meter.notifyCut();
    expect(meter.node.uCut.value).toBe(1);

    const read = await meter.readbackAsync();
    expect(read.gain).toBeCloseTo(1.45, 3);
    expect(read.targetGain).toBeCloseTo(1.6, 3);
    expect(read.meanLuma).toBeCloseTo(0.15, 3);
    expect(read.frame).toBe(12);
    expect(EXPOSURE_METER_DEFAULTS.width).toBe(64);
    meter.dispose();
  });

  it('degrades gracefully when WebGPU compute is absent (WebGL 2 / Node)', async () => {
    const meter = createSceneExposureMeter(vec4(0.5, 0.5, 0.5, 1), { backend: { isWebGPUBackend: false } }, { enabled: true });
    expect(meter.supported).toBe(false);
    expect(meter.computeNodes.length).toBe(0);
    const read = await meter.readbackAsync();
    expect(read.gain).toBe(1);
    meter.dispose();
  });
});

describe('Section 4: per-pass GPU profiler, lighting budget & CPU-spike immunity', () => {
  it('computes exact p50/p90/p99 percentiles and tracks per-pass GPU timings', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 0.9)).toBe(9);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 0.99)).toBe(100);
    expect(PASS_BUCKETS).toContain('shadow');
    expect(PASS_BUCKETS).toContain('gi');
    expect(PASS_BUCKETS).toContain('volumetrics');

    const profiler = createGPUProfiler({ backend: { hasTimestamp: false } });
    for (let i = 1; i <= 20; i++) {
      profiler.recordManualSample({
        gpuMs: 4.0 + (i % 3) * 0.5,
        cpuMs: i === 20 ? 32.0 : 8.0,
        passes: { shadow: 1.2, scene: 1.8, ao: 0.7, post: 0.5 },
      });
    }
    const st = profiler.stats();
    expect(st.p50FrameMs).toBe(8);
    expect(st.p99FrameMs).toBe(32);
    expect(st.passes.shadow).toBeCloseTo(1.2, 2);
    expect(st.passes.ao).toBeCloseTo(0.7, 2);
    profiler.dispose();
  });

  it('preserves full render resolution during a CPU-only physics spike when GPU lighting stays within budget', () => {
    const scenePass = { setResolutionScale: vi.fn() };
    const volPass = { setResolutionScale: vi.fn() };
    const ao = { resolutionScale: 1.0 };
    const ssr = { resolutionScale: 1.0 };
    const ssgi = { resolutionScale: 1.0 };
    const post = {
      scenePass,
      upscale: { scale: 1.0 },
      volumetricFog: { volPass },
      ao,
      ssr,
      ssgi,
    };

    const budget = createLightingBudget({
      post,
      budgetMs: 6.0,
      enabled: true,
      cooldownMs: 0,
      windowSize: 8,
    });

    // Inject 20 frames of 35ms CPU-only physics spikes while GPU lighting holds steady at 3.5ms (< 6ms budget)
    for (let i = 0; i < 20; i++) {
      budget.sample({ cpuMs: 35.0, gpuMs: 3.5, nowMs: i * 100 });
    }
    expect(budget.scale).toBe(1.0);
    expect(budget.adjustments).toBe(0);
    expect(scenePass.setResolutionScale).not.toHaveBeenCalled();

    // Now push GPU lighting over budget (9.5ms > 6ms): expensive secondary passes scale down BEFORE renderScale!
    for (let i = 0; i < 8; i++) {
      budget.sample({ cpuMs: 12.0, gpuMs: 9.5, nowMs: 3000 + i * 100 });
    }
    expect(budget.scales.volumetrics).toBeLessThan(0.5);
    expect(budget.scale).toBe(1.0); // primary viewport sharpness preserved while volumetrics trimmed first!

    // Push further over budget until volumetrics -> gi -> reflections -> ao -> renderScale step down independently
    for (let step = 0; step < 12; step++) {
      for (let i = 0; i < 8; i++) {
        budget.sample({ cpuMs: 12.0, gpuMs: 9.5, nowMs: 5000 + step * 1000 + i * 50 });
      }
    }
    expect(budget.scales.gi).toBeLessThan(1.0);
    expect(budget.scales.reflections).toBeLessThan(1.0);
    expect(budget.scales.ao).toBeLessThan(1.0);
    expect(budget.scale).toBeLessThan(1.0);

    const rep = budget.report({ sceneId: 'street-to-room', preset: 'high' });
    expect(rep.p99FrameMs).toBeGreaterThanOrEqual(35);
    expect(rep.budgetMs).toBe(6.0);
    budget.dispose();
  });

  it('autoScaler also ignores CPU spikes when gpuMs is provided', () => {
    const scenePass = { setResolutionScale: vi.fn() };
    const scaler = createAutoScaler({
      post: { scenePass, upscale: { scale: 1.0 } },
      targetFps: 60,
      enabled: true,
      cooldownMs: 0,
      windowSize: 8,
    });
    for (let i = 0; i < 16; i++) {
      scaler.sample(40.0, i * 100, { gpuMs: 4.0, budgetMs: 8.0 });
    }
    expect(scaler.scale).toBe(1.0);
    expect(scaler.adjustments).toBe(0);
  });
});
