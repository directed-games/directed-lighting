// Live parametric coloration / grading (zero shader rebuilds), `.cube` 3D LUT loader/parser,
// and eye-adaptation auto-exposure controller.
import * as THREE from 'three/webgpu';
import { uniform, vec3, float, mix, luminance, clamp, smoothstep, pow } from 'three/tsl';
import { LUTCubeLoader } from 'three/addons/loaders/LUTCubeLoader.js';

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
  minGain = 0.65,
  maxGain = 1.85,
  targetLuma = 0.45,
  speedUp = 1.8, // adapting darker (bright flash / stepping outside)
  speedDown = 0.85, // adapting brighter (stepping into shade / night)
} = {}) {
  let enabled = false;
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
