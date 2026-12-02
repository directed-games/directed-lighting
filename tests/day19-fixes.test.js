import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { texture, vec4 } from 'three/tsl';
import {
  kelvinToLinear,
  clearSkyIlluminance,
  sunlightAtElevation,
  createSky,
  createDust,
  createDaylight,
  createWorldVelocity,
  createPost,
  createSceneExposureMeter,
  createLightingContext,
  QUALITY_PRESETS,
} from '../src/index.js';

function makeStubRenderer({ webgpu = true } = {}) {
  return {
    contextNode: null,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    shadowMap: { enabled: true },
    backend: webgpu
      ? { isWebGPUBackend: true, device: { createComputePipeline() {}, limits: {} } }
      : { isWebGPUBackend: false },
    domElement: { width: 1280, height: 720 },
    info: { render: {}, memory: {} },
    getDrawingBufferSize(v) { return v.set(1280, 720); },
    hasInitialized: () => false,
  };
}

function makeFakeSky(model = 'stylized') {
  return {
    model,
    sun: new THREE.DirectionalLight('#ffffff', 1),
    sunDir: new THREE.Vector3(0, 1, 0),
    uniforms: {
      top: { value: new THREE.Color() },
      horizon: { value: new THREE.Color() },
      ground: { value: new THREE.Color() },
      haze: { value: new THREE.Color() },
      sunColour: { value: new THREE.Color() },
      glow: { value: 0 },
      density: { value: 0 },
      cloudLight: { value: 0 },
      stars: { value: 0 },
      spin: { value: 0 },
      sunShown: { value: 1 },
      air: { value: 1 },
    },
    setLight(dir, col, intensity) {
      this.sunDir.copy(dir).normalize();
      this.sun.color.copy(col);
      this.sun.intensity = intensity;
    },
    environment() {},
  };
}

function graphContains(root, target) {
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== 'object' || seen.has(n)) continue;
    if (n === target) return true;
    seen.add(n);
    if (typeof n.getChildren === 'function') {
      for (const c of n.getChildren()) stack.push(c);
    }
    if (n.textureNode) stack.push(n.textureNode);
    if (n.inputNode) stack.push(n.inputNode);
  }
  return false;
}

describe('physical sun air-mass transmittance & sky calibration (Day 19)', () => {
  it('kelvinToLinear normalizes to unit luminance and tracks warm-to-cool chromaticity', () => {
    for (const K of [2000, 3500, 5778, 6500, 13000, 22000]) {
      const c = kelvinToLinear(K);
      const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      expect(lum).toBeCloseTo(1.0, 4);
    }
    const warm = kelvinToLinear(3000);
    const d65 = kelvinToLinear(6500);
    const sky = kelvinToLinear(13000);
    expect(warm.r).toBeGreaterThan(warm.b * 3);
    expect(Math.abs(d65.r - d65.b)).toBeLessThan(0.08);
    expect(sky.b).toBeGreaterThan(sky.r * 1.3);
  });

  it('sunlightAtElevation yields golden low sun (not maroon) and ~100k lux midday sun', () => {
    const horizon = sunlightAtElevation(0);
    expect(horizon.illuminance).toBe(0);
    expect(horizon.normalized).toBe(0);

    const low = sunlightAtElevation(5);
    expect(low.illuminance).toBeGreaterThan(5000);
    expect(low.color.r).toBeGreaterThan(low.color.g);
    expect(low.color.g).toBeGreaterThan(low.color.b);
    // Warm golden amber (R/G ~1.3–1.6), not maroon (#ff7f4c linear has R/G ~4.7).
    expect(low.color.r / low.color.g).toBeLessThan(2.2);

    const noon = sunlightAtElevation(60);
    expect(noon.illuminance).toBeGreaterThan(80000);
    expect(noon.illuminance).toBeLessThan(125000);
    expect(noon.normalized).toBeCloseTo(1.0, 4);
    // 5778 K blackbody through ~1.15 air masses is ~5200 K warm-white (R/B ~1.42), much cooler than 5° low sun.
    expect(noon.color.r / noon.color.b).toBeLessThan(1.6);
    expect(low.color.r / low.color.b).toBeGreaterThan((noon.color.r / noon.color.b) * 2);
  });

  it('clearSkyIlluminance rises monotonically from horizon to zenith', () => {
    expect(clearSkyIlluminance(0)).toBeCloseTo(800, 1);
    expect(clearSkyIlluminance(30)).toBeGreaterThan(clearSkyIlluminance(5));
    expect(clearSkyIlluminance(90)).toBeCloseTo(16300, 1);
  });

  it('createDaylight sunModel physical avoids low-sun maroon and dusk blackout', () => {
    const ctx = createLightingContext();
    const sky = makeFakeSky('physical');
    const renderer = { toneMappingExposure: 1.0 };
    const dl = createDaylight({ sky, renderer, hour: 17.5, minutes: 0, sunModel: 'physical', context: ctx });

    expect(dl.sunModel).toBe('physical');
    expect(sky.sun.intensity).toBeGreaterThan(0.2);
    expect(sky.sun.color.r / sky.sun.color.g).toBeLessThan(2.2);

    // Dusk (18.4): physical mode keeps moonFloor instead of collapsing to 0.05.
    dl.setHour(18.4, { refreshEnv: false });
    expect(sky.sun.intensity).toBeGreaterThanOrEqual(0.25);

    // Auto mode follows sky.model.
    dl.setSunModel('auto');
    dl.setHour(17.5, { refreshEnv: false });
    expect(sky.sun.color.r / sky.sun.color.g).toBeLessThan(2.2);
  });
});

describe('SSSNode contact shadows & SSGI masking fixes', () => {
  const build = (quality, extra = {}) => {
    const sun = new THREE.DirectionalLight('#ffffff', 4);
    sun.castShadow = true;
    return createPost(
      makeStubRenderer(),
      new THREE.Scene(),
      new THREE.PerspectiveCamera(50, 1, 0.1, 500),
      quality,
      { sun, context: createLightingContext(), ...extra },
    );
  };

  it('runs prepass contact shadows even when quality.ao is false', () => {
    const post = build({ ...QUALITY_PRESETS.high, ao: false }, { occlusion: new THREE.Scene() });
    expect(post.ao).toBeNull();
    expect(post.prePass).not.toBeNull();
    expect(post.contact).not.toBeNull();
    expect(post.lightingTerms.shadow).toHaveLength(1);
    post.dispose();
  });

  it('falls back to scene-depth SSS contact shadows when occlusion scene is omitted or contactDepth is scene', () => {
    const post = build({ ...QUALITY_PRESETS.high, ao: false }, { occlusion: null });
    expect(post.prePass).toBeNull();
    expect(post.contact).not.toBeNull();
    expect(post.lightingTerms.shadow).toHaveLength(0);
    post.dispose();

    const explicit = build({ ...QUALITY_PRESETS.high, ao: false }, { occlusion: new THREE.Scene(), contactDepth: 'scene' });
    expect(explicit.prePass).toBeNull();
    expect(explicit.contact).not.toBeNull();
    explicit.dispose();
  });

  it('builds SSGI with clamped HDR input and cosine AO without double-AO', () => {
    const ssgiCfg = { scale: 0.5, slices: 2, steps: 8, intensity: 6, maxInput: 24, sunThreshold: 3.5 };
    const post = build({ ...QUALITY_PRESETS.high, ssgi: ssgiCfg }, { occlusion: new THREE.Scene() });
    expect(post.ssgi).not.toBeNull();
    expect(post.ao).toBeNull();
    expect(post.contact).not.toBeNull();
    post.dispose();
  });
});

describe('world-space TRAA velocity helper, sky/dust MRT, and TRAA-before-bloom ordering', () => {
  it('createWorldVelocity initializes previous matrices cleanly on first update and resets on cut', () => {
    const v = createWorldVelocity();
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
    cam.position.set(1, 2, 3);
    cam.updateMatrixWorld();

    v.update(cam);
    expect(v.seen.value.elements).toEqual(v.seenBefore.value.elements);

    cam.position.set(5, 2, 3);
    v.update(cam);
    expect(v.seen.value.elements).not.toEqual(v.seenBefore.value.elements);

    v.reset();
    v.update(cam);
    expect(v.seen.value.elements).toEqual(v.seenBefore.value.elements);
  });

  it('places TRAA before bloom and routes sky/still/zero velocity through scenePass MRT without touching material.mrtNode', () => {
    const scene = new THREE.Scene();
    const renderer = makeStubRenderer();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
    const ctx = createLightingContext();
    const sky = createSky(scene, renderer, undefined, QUALITY_PRESETS.high, { context: ctx });
    const post = createPost(renderer, scene, camera, QUALITY_PRESETS.high, { sky, sun: sky.sun, context: ctx });

    expect(post.worldVelocity).not.toBeNull();
    expect(post.traa).not.toBeNull();
    expect(post.bloom).not.toBeNull();
    // TRAA feeds bloom (bloom runs AFTER TRAA, not before).
    expect(graphContains(post.bloom, post.traa)).toBe(true);
    expect(graphContains(post.traa, post.bloom)).toBe(false);
    // Sky dome uses userData.worldVelocity = 'sky' and keeps mrtNode === null so PMREMGenerator never sees an empty OutputType.
    expect(sky.dome.material.userData.worldVelocity).toBe('sky');
    expect(sky.dome.material.mrtNode).toBeNull();

    const selector = post.scenePass.getMRT().get('velocity');
    expect(selector).toBe(post.worldVelocity.select);
    expect(selector.setup({ material: { userData: { worldVelocity: 'zero' } } })).toBe(post.worldVelocity.zero);
    expect(selector.setup({ material: { userData: { worldVelocity: 'still' } } })).toBe(post.worldVelocity.still);
    expect(selector.setup({ material: { userData: { worldVelocity: 'sky' } } })).toBeTruthy();
    expect(selector.setup({ material: { userData: {} } }).isNode).toBe(true);

    post.dispose();
    sky.dispose();
  });

  it('marks additive dust motes and haze cards with zero worldVelocity and leaves mrtNode null', () => {
    const scene = new THREE.Scene();
    const renderer = makeStubRenderer();
    const ctx = createLightingContext();
    const sky = createSky(scene, renderer, undefined, QUALITY_PRESETS.high, { context: ctx });
    const dust = createDust(scene, QUALITY_PRESETS.high, sky, { context: ctx });
    let checked = 0;
    dust.traverse((o) => {
      if (o.material) {
        expect(o.material.userData.worldVelocity).toBe('zero');
        expect(o.material.mrtNode).toBeNull();
        checked++;
      }
    });
    expect(checked).toBeGreaterThanOrEqual(2);
    dust.dispose();
    sky.dispose();
  });
});

describe('ExposureMeterNode sky de-weighting & highlight headroom cap', () => {
  it('supports optional depthNode, skyWeight, and highlightHeadroom with legacy defaults', () => {
    const renderer = makeStubRenderer({ webgpu: true });
    const depth = texture(new THREE.DepthTexture(4, 4));
    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 400);
    const meter = createSceneExposureMeter(vec4(0.5, 0.5, 0.5, 1), renderer, {
      enabled: true,
      depthNode: depth,
      camera,
      skyWeight: 0.2,
      highlightHeadroom: 3.9,
    });

    expect(meter.supported).toBe(true);
    expect(meter.skyWeight).toBeCloseTo(0.2);
    expect(meter.highlightHeadroom).toBeCloseTo(3.9);

    meter.setSkyWeight(0.35, 15, 30);
    expect(meter.skyWeight).toBeCloseTo(0.35);
    meter.setHighlightHeadroom(4.2);
    expect(meter.highlightHeadroom).toBeCloseTo(4.2);
    meter.dispose();

    const legacy = createSceneExposureMeter(vec4(0.5, 0.5, 0.5, 1), renderer, { enabled: true });
    expect(legacy.skyWeight).toBe(1);
    expect(legacy.highlightHeadroom).toBe(0);
    legacy.dispose();
  });
});
