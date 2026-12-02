// Live parametric coloration / grading (zero shader rebuilds), `.cube` 3D LUT loader/parser,
// and eye-adaptation auto-exposure controller.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, uniform, storage, instanceIndex, vec2, vec3, vec4, ivec2, float, int, uint,
  mix, luminance, clamp, smoothstep, pow, exp, exp2, log2, dot, max, min, select,
  atomicAdd, atomicLoad, atomicStore, textureLoad, convertToTexture,
} from 'three/tsl';
import { LUTCubeLoader } from 'three/addons/loaders/LUTCubeLoader.js';
import { hasCompute } from './renderer.js';

export const LIVE_GRADE_DEFAULTS = {
  temperature: 0, // -1 (cool blue) to +1 (warm amber)
  tint: 0, // -1 (green) to +1 (magenta)
  contrast: 1, // 0.5 to 1.8
  saturation: 1, // 0 to 2
  vibrance: 0, // -1 to +1 (boosts muted colors more than saturated ones)
  lift: 0, // -0.15 to +0.15 (shadow floor)
  gamma: 1, // 0.6 to 1.6 (midtones)
  gain: 1, // 0.5 to 1.8 (highlights)
  shadowsTint: '#ffffff',
  highlightsTint: '#ffffff',
};

/** Creates live TSL uniforms for real-time parametric color grading. */
export function createColorGradeUniforms(overrides = {}) {
  const G = { ...LIVE_GRADE_DEFAULTS, ...overrides };
  return {
    temperature: uniform(G.temperature),
    tint: uniform(G.tint),
    contrast: uniform(G.contrast),
    saturation: uniform(G.saturation),
    vibrance: uniform(G.vibrance),
    lift: uniform(G.lift),
    gamma: uniform(G.gamma),
    gain: uniform(G.gain),
    shadowsTint: uniform(new THREE.Color(G.shadowsTint)),
    highlightsTint: uniform(new THREE.Color(G.highlightsTint)),
    reset() {
      this.temperature.value = LIVE_GRADE_DEFAULTS.temperature;
      this.tint.value = LIVE_GRADE_DEFAULTS.tint;
      this.contrast.value = LIVE_GRADE_DEFAULTS.contrast;
      this.saturation.value = LIVE_GRADE_DEFAULTS.saturation;
      this.vibrance.value = LIVE_GRADE_DEFAULTS.vibrance;
      this.lift.value = LIVE_GRADE_DEFAULTS.lift;
      this.gamma.value = LIVE_GRADE_DEFAULTS.gamma;
      this.gain.value = LIVE_GRADE_DEFAULTS.gain;
      this.shadowsTint.value.set(LIVE_GRADE_DEFAULTS.shadowsTint);
      this.highlightsTint.value.set(LIVE_GRADE_DEFAULTS.highlightsTint);
    },
  };
}

/**
 * Applies live parametric coloration (white balance temperature/tint, shadows/highlights tint,
 * lift/gamma/gain, contrast, saturation, vibrance) to a display-space RGB node.
 */
export function applyLiveColorGrade(rgbNode, u) {
  let c = rgbNode;
  // White balance temperature (warm/cool) + green/magenta tint
  const wb = vec3(
    float(1).add(u.temperature.mul(0.14)).add(u.tint.mul(0.06)),
    float(1).sub(u.tint.mul(0.08)),
    float(1).sub(u.temperature.mul(0.14)).add(u.tint.mul(0.06)),
  );
  c = c.mul(wb);

  // Shadow / highlight tinting
  const l0 = luminance(c);
  const hiMask = smoothstep(0.25, 0.85, l0);
  c = c.mul(mix(u.shadowsTint, u.highlightsTint, hiMask));

  // Lift (shadows), Gain (highlights), Gamma (midtones), Contrast
  c = c.mul(u.gain).add(u.lift.mul(float(1).sub(c)));
  c = pow(c.max(1e-5), vec3(float(1).div(u.gamma.max(0.1))));
  c = c.sub(0.5).mul(u.contrast).add(0.5);

  // Saturation + vibrance
  const l1 = luminance(c);
  const maxCh = c.r.max(c.g).max(c.b);
  const minCh = c.r.min(c.g).min(c.b);
  const satMask = float(1).sub(maxCh.sub(minCh).clamp(0, 1));
  const effectiveSat = u.saturation.add(u.vibrance.mul(satMask).mul(0.5)).max(0);
  c = mix(vec3(l1), c, effectiveSat);

  return clamp(c, 0, 1);
}

/** Parses an Adobe `.cube` 3D LUT string into `{ title, size, texture3D }`. */
export function parseCubeLUT(text) {
  const loader = new LUTCubeLoader();
  loader.type = THREE.FloatType;
  return loader.parse(text);
}

/** Loads a `.cube` 3D LUT from a URL into `{ title, size, texture3D }`. */
export async function loadCubeLUT(url) {
  const loader = new LUTCubeLoader();
  loader.type = THREE.FloatType;
  return loader.loadAsync(url);
}

/**
 * Eye-adaptation auto-exposure controller: smoothly adapts exposure gain toward a target luminance
 * key based on live sun intensity, view alignment toward the sun, ambient light level, and active
 * interior/exterior lighting volumes (with separate bright-adaptation and dark-adaptation speeds).
 */
export function createAutoExposure({
  enabled: initialEnabled = false,
  minGain = 0.65,
  maxGain = 1.85,
  targetLuma = 0.45,
  speedUp = 1.8, // adapting darker (bright flash / stepping outside)
  speedDown = 0.85, // adapting brighter (stepping into shade / night)
} = {}) {
  let enabled = !!initialEnabled;
  let gain = 1.0;

  return {
    get enabled() { return enabled; },
    setEnabled(on) { enabled = !!on; if (!enabled) gain = 1.0; },
    get gain() { return gain; },
    reset() { gain = 1.0; },
    /**
     * Advances eye adaptation by `dt` seconds.
     * `estimatedLuminance`: current scene luminance estimate (e.g. from ambient + sun + facing sun + volume).
     */
    update(dt, { estimatedLuminance = 0.45 } = {}) {
      if (!enabled) return 1.0;
      const desired = THREE.MathUtils.clamp(targetLuma / Math.max(0.08, estimatedLuminance), minGain, maxGain);
      const speed = desired < gain ? speedUp : speedDown;
      const alpha = 1 - Math.exp(-Math.max(0, dt) * speed);
      gain += (desired - gain) * alpha;
      return gain;
    },
  };
}

export const EXPOSURE_METER_DEFAULTS = {
  width: 64,
  height: 36,
  minLog2: -8.0, // ~0.0039 linear
  maxLog2: 6.0, // 64.0 linear (14-stop histogram window)
  centerWeight: 0.65, // 0 = uniform average, 1 = strong center-weighted metering
  minGain: 0.25,
  maxGain: 4.0,
  targetLuma: 0.22, // scene-linear middle-grey key
  speedUp: 3.0, // faster bright adaptation (turning into window / stepping into sun)
  speedDown: 1.1, // slower dark adaptation (stepping into dim room)
  lowPercentile: 0.12, // clip darkest shadow floor
  highPercentile: 0.94, // clip brightest specular spikes
  // Optional depth-aware sky/far-rim de-weighting & cube-mean highlight headroom ceiling
  // (adapted from mrdoob, Codevember 2026 Day 19 `exposure.js`, MIT). Defaults preserve legacy behavior.
  skyWeight: 1.0, // 1.0 = no sky de-weighting; e.g. 0.2 weights far/sky pixels at 20%
  skyFadeStart: 18.0,
  skyFadeEnd: 26.0,
  highlightHeadroom: 0.0, // 0 = disabled; e.g. 3.9 caps cube-mean highlights <= 3.9 stops over middle grey
};

let _meterState;

class ExposureMeterNode extends THREE.Node {
  static get type() { return 'ExposureMeterNode'; }

  constructor(inputNode, renderer, options = {}) {
    super('vec4');
    const C = { ...EXPOSURE_METER_DEFAULTS, ...options };
    this.isExposureMeterNode = true;
    this.updateBeforeType = THREE.NodeUpdateType.FRAME;
    this.config = C;
    this.renderer = renderer;
    this.useCompute = hasCompute(renderer);
    this.inputNode = convertToTexture(inputNode);

    this.uEnabled = uniform(options.enabled ? 1 : 0);
    this.uCenterWeight = uniform(C.centerWeight);
    this.uMinGain = uniform(C.minGain);
    this.uMaxGain = uniform(C.maxGain);
    this.uTargetLuma = uniform(C.targetLuma);
    this.uSpeedUp = uniform(C.speedUp);
    this.uSpeedDown = uniform(C.speedDown);
    this.uLowPercentile = uniform(C.lowPercentile);
    this.uHighPercentile = uniform(C.highPercentile);
    this.uSkyWeight = uniform(C.skyWeight);
    this.uSkyFadeStart = uniform(C.skyFadeStart);
    this.uSkyFadeEnd = uniform(C.skyFadeEnd);
    this.uHighlightHeadroom = uniform(C.highlightHeadroom);
    this.camera = options.camera || null;
    this.depthNode = options.depthNode || null;
    this.uCamNear = uniform(this.camera ? this.camera.near : 0.1);
    this.uCamFar = uniform(this.camera ? this.camera.far : 500);
    this.uDt = uniform(1 / 60);
    this.uCut = uniform(0);
    this._fallbackGain = uniform(1);

    this._meterRT = null;
    this._quadMesh = null;
    this._quadMaterial = null;
    this._histAttr = null;
    this._stateAttr = null;
    this._histCompute = null;
    this._adaptCompute = null;
    this._computeNodes = [];

    if (this.useCompute) {
      const W = C.width, H = C.height;
      const logSpan = Math.max(1, C.maxLog2 - C.minLog2);
      const totalPx = W * H;

      this._meterRT = new THREE.RenderTarget(W, H, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
      this._meterRT.texture.name = 'ExposureMeter.Downsample';

      this._quadMaterial = new THREE.NodeMaterial();
      this._quadMaterial.name = 'ExposureMeter.Downsample';
      this._quadMaterial.fragmentNode = vec4(this.inputNode.rgb, this.depthNode ? this.depthNode.r : float(0));
      this._quadMesh = new THREE.QuadMesh(this._quadMaterial);

      this._histAttr = new THREE.StorageBufferAttribute(256, 1, Uint32Array);
      this._stateAttr = new THREE.StorageBufferAttribute(new Float32Array([1.0, 1.0, C.targetLuma, 0.0]), 1);
      const histAtomic = storage(this._histAttr, 'uint', 256).toAtomic();
      const stateWrite = storage(this._stateAttr, 'float', 4);
      const meterTex = this._meterRT.texture;

      // Pass 1: 256-bin center-weighted log2-luminance histogram over pre-tonemap 64×36 HDR image
      this._histCompute = Fn(() => {
        If(instanceIndex.lessThan(uint(totalPx)), () => {
          const x = instanceIndex.mod(uint(W));
          const y = instanceIndex.div(uint(W));
          const sample = textureLoad(meterTex, ivec2(int(x), int(y)));
          const c = sample.rgb.max(vec3(0));
          const luma = luminance(c);

          const uvX = float(x).add(0.5).div(float(W)).sub(0.5);
          const uvY = float(y).add(0.5).div(float(H)).sub(0.5);
          const r2 = dot(vec2(uvX, uvY), vec2(uvX, uvY));
          let w = mix(float(1), exp(r2.mul(-10.0)), this.uCenterWeight);
          if (this.depthNode) {
            const away = this.uCamNear.mul(this.uCamFar).div(max(this.uCamFar.sub(sample.a.mul(this.uCamFar.sub(this.uCamNear))), float(1e-4)));
            const farMask = smoothstep(this.uSkyFadeStart, this.uSkyFadeEnd, away);
            w = w.mul(mix(float(1), this.uSkyWeight, farMask));
          }
          const wInt = uint(max(float(1), w.mul(64.0)));

          const norm = clamp(log2(max(luma, float(1e-4))).sub(float(C.minLog2)).div(float(logSpan)), float(0), float(1));
          const bin = select(luma.lessThanEqual(float(Math.pow(2, C.minLog2))), uint(0), uint(norm.mul(255.0)));
          atomicAdd(histAtomic.element(bin), wInt);
        });
      })().compute(totalPx).setName('ExposureMeter.Histogram');

      // Pass 2: Percentile-clipped weighted log-average + optional cube-mean highlight cap + asymmetric adaptation
      this._adaptCompute = Fn(() => {
        const totalW = float(0).toVar('totalW');
        Loop({ start: 0, end: 256, type: 'uint', name: 'bin', condition: '<' }, ({ bin }) => {
          totalW.addAssign(float(atomicLoad(histAtomic.element(bin))));
        });

        const loCut = totalW.mul(this.uLowPercentile);
        const hiCut = totalW.mul(this.uHighPercentile);
        const cumW = float(0).toVar('cumW');
        const keptW = float(0).toVar('keptW');
        const logSum = float(0).toVar('logSum');
        const cubeSum = float(0).toVar('cubeSum');

        Loop({ start: 0, end: 256, type: 'uint', name: 'bin', condition: '<' }, ({ bin }) => {
          const wVal = float(atomicLoad(histAtomic.element(bin)));
          atomicStore(histAtomic.element(bin), uint(0));
          const nextCum = cumW.add(wVal);
          const segLo = max(cumW, loCut);
          const segHi = min(nextCum, hiCut);
          const kept = max(float(0), segHi.sub(segLo));
          const binLog = float(C.minLog2).add(float(bin).div(255.0).mul(float(logSpan)));
          logSum.addAssign(kept.mul(binLog));
          keptW.addAssign(kept);
          // Scaled cube-mean (shifted by maxLog2 to prevent FP32 overflow) for optional highlight headroom ceiling.
          cubeSum.addAssign(wVal.mul(exp2(binLog.sub(float(C.maxLog2)).mul(3.0))));
          cumW.assign(nextCum);
        });

        const fallbackLog = log2(max(this.uTargetLuma, float(1e-4)));
        const avgLog = select(keptW.greaterThan(float(1)), logSum.div(keptW.max(1)), fallbackLog);
        const highlightsLog = log2(max(cubeSum.div(max(totalW, float(1))), float(1e-9))).div(3.0).add(float(C.maxLog2));
        const heldLog = select(this.uHighlightHeadroom.greaterThan(0.001), max(avgLog, highlightsLog.sub(this.uHighlightHeadroom)), avgLog);
        const meanLuma = exp2(heldLog);
        const targetGain = clamp(this.uTargetLuma.div(max(meanLuma, float(0.004))), this.uMinGain, this.uMaxGain);

        const prevGain = stateWrite.element(0);
        const prevFrame = stateWrite.element(3);
        const speed = select(targetGain.lessThan(prevGain), this.uSpeedUp, this.uSpeedDown);
        const instant = this.uCut.greaterThan(0.5).or(prevFrame.lessThan(0.5));
        const alpha = select(instant, float(1), float(1).sub(exp(this.uDt.negate().mul(speed))));
        const nextGain = mix(prevGain, targetGain, alpha);

        stateWrite.element(0).assign(nextGain);
        stateWrite.element(1).assign(targetGain);
        stateWrite.element(2).assign(meanLuma);
        stateWrite.element(3).assign(prevFrame.add(1));
      })().compute(1).setName('ExposureMeter.Adapt');

      this._computeNodes = [this._histCompute, this._adaptCompute];
    }
  }

  get computeNodes() { return this._computeNodes; }

  updateBefore(frame) {
    if (!this.useCompute || this.uEnabled.value <= 0.5) return;
    const { renderer } = frame;
    if (!renderer) return;
    if (this.camera) {
      this.uCamNear.value = this.camera.near;
      this.uCamFar.value = this.camera.far;
    }

    // Ensure upstream texture node has rendered before we downsample it
    if (this.inputNode.isPassTextureNode && this.inputNode.passNode) {
      frame.updateBeforeNode(this.inputNode.passNode);
    } else if (this.inputNode.isRTTNode) {
      frame.updateBeforeNode(this.inputNode);
    }

    _meterState = THREE.RendererUtils.resetRendererState(renderer, _meterState);
    renderer.setRenderTarget(this._meterRT);
    this._quadMesh.render(renderer);
    renderer.setRenderTarget(null);
    THREE.RendererUtils.restoreRendererState(renderer, _meterState);

    renderer.compute(this._computeNodes);
    if (this.uCut.value > 0.5) this.uCut.value = 0;
  }

  setup() {
    const activeGain = this.useCompute
      ? storage(this._stateAttr, 'float', 4).toReadOnly().element(0)
      : this._fallbackGain;
    const gain = mix(float(1), activeGain, this.uEnabled);
    return vec4(this.inputNode.rgb.mul(gain), this.inputNode.a);
  }

  async readbackAsync() {
    if (!this.useCompute || !this.renderer || typeof this.renderer.getArrayBufferAsync !== 'function') {
      return { gain: this._fallbackGain.value, targetGain: this._fallbackGain.value, meanLuma: this.uTargetLuma.value, frame: 0 };
    }
    const buf = await this.renderer.getArrayBufferAsync(this._stateAttr);
    const f = new Float32Array(buf);
    return { gain: f[0], targetGain: f[1], meanLuma: f[2], frame: f[3] };
  }

  dispose() {
    if (this._meterRT) { this._meterRT.dispose(); this._meterRT = null; }
    if (this._quadMaterial) { this._quadMaterial.dispose(); this._quadMaterial = null; }
    if (this._quadMesh && typeof this._quadMesh.dispose === 'function') { this._quadMesh.dispose(); this._quadMesh = null; }
    super.dispose();
  }
}

/**
 * Creates a GPU pre-tonemap scene exposure meter:
 * Downsamples the linear HDR frame right before tone mapping into a 64×36 buffer, computes a
 * center-weighted 256-bin log2-luminance histogram with percentile outlier clipping, and adapts
 * exposure on-GPU with separate light/dark adaptation speeds and single-frame camera-cut snap.
 */
export function createSceneExposureMeter(inputNode, renderer, options = {}) {
  const node = new ExposureMeterNode(inputNode, renderer, options);
  let enabled = !!options.enabled;

  return {
    node,
    get supported() { return node.useCompute; },
    get computeNodes() { return node.computeNodes; },
    get enabled() { return enabled; },
    setEnabled(on) {
      enabled = !!on;
      node.uEnabled.value = enabled ? 1 : 0;
      if (enabled) node.uCut.value = 1;
    },
    get centerWeight() { return node.uCenterWeight.value; },
    setCenterWeight(v) { node.uCenterWeight.value = THREE.MathUtils.clamp(v, 0, 1); },
    get minGain() { return node.uMinGain.value; },
    get maxGain() { return node.uMaxGain.value; },
    setLimits(minG, maxG) {
      node.uMinGain.value = Math.max(0.01, minG);
      node.uMaxGain.value = Math.max(node.uMinGain.value, maxG);
    },
    get targetLuma() { return node.uTargetLuma.value; },
    setTargetLuma(v) { node.uTargetLuma.value = Math.max(0.01, v); },
    get speedUp() { return node.uSpeedUp.value; },
    get speedDown() { return node.uSpeedDown.value; },
    setAdaptationSpeeds(up, down) {
      if (up != null) node.uSpeedUp.value = Math.max(0.05, up);
      if (down != null) node.uSpeedDown.value = Math.max(0.05, down);
    },
    setPercentiles(low, high) {
      node.uLowPercentile.value = THREE.MathUtils.clamp(low, 0, 0.9);
      node.uHighPercentile.value = THREE.MathUtils.clamp(high, node.uLowPercentile.value + 0.05, 1);
    },
    get skyWeight() { return node.uSkyWeight.value; },
    setSkyWeight(weight, fadeStart = null, fadeEnd = null) {
      node.uSkyWeight.value = THREE.MathUtils.clamp(weight, 0, 1);
      if (fadeStart != null) node.uSkyFadeStart.value = Math.max(0.1, fadeStart);
      if (fadeEnd != null) node.uSkyFadeEnd.value = Math.max(node.uSkyFadeStart.value + 0.1, fadeEnd);
    },
    get highlightHeadroom() { return node.uHighlightHeadroom.value; },
    setHighlightHeadroom(stops) { node.uHighlightHeadroom.value = Math.max(0, stops || 0); },
    /** Forces exposure to snap immediately on the very next rendered frame (zero cut lag). */
    notifyCut() { node.uCut.value = 1; },
    reset() { node.uCut.value = 1; node._fallbackGain.value = 1; },
    /** Feeds frame delta time (seconds) to the GPU adaptation integrator. */
    step(dt = 1 / 60) { node.uDt.value = Math.max(0, Math.min(dt, 0.25)); },
    /** Diagnostic async GPU readback (`{ gain, targetGain, meanLuma, frame }`); never called in hot loop. */
    readbackAsync() { return node.readbackAsync(); },
    dispose() { node.dispose(); },
  };
}
