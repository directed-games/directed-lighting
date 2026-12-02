import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import {
  createLightingContext,
  setWind,
  createSky,
  createDust,
  createDaylight,
  SANDSTORM_DEFAULTS,
  QUALITY_PRESETS,
} from '../src/index.js';
import { makeTestRig } from './helpers/rig.js';

function makeStubRenderer() {
  return {
    contextNode: null,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    shadowMap: { enabled: true },
    backend: { isWebGPUBackend: true, device: { createComputePipeline() {}, limits: {} } },
    domElement: { width: 1280, height: 720 },
    info: { render: {}, memory: {} },
    getDrawingBufferSize(v) { return v.set(1280, 720); },
    hasInitialized: () => false,
  };
}

describe('unified wind setter and live dust drift', () => {
  it('accepts degrees, radians, arrays, and vectors along with strength and gust', () => {
    const ctx = createLightingContext();
    expect(ctx.wind.gust.value).toBe(1);

    setWind({ direction: 90, strength: 0.75, gust: 1.4, context: ctx });
    expect(ctx.wind.toward.value.x).toBeCloseTo(0, 5);
    expect(ctx.wind.toward.value.y).toBeCloseTo(1, 5);
    expect(ctx.wind.strength.value).toBeCloseTo(0.75);
    expect(ctx.wind.gust.value).toBeCloseTo(1.4);

    setWind({ direction: [3, 4], context: ctx });
    expect(ctx.wind.toward.value.x).toBeCloseTo(0.6, 5);
    expect(ctx.wind.toward.value.y).toBeCloseTo(0.8, 5);

    setWind({ toward: { x: 0, z: -2 }, strength: -5, gust: -2, context: ctx });
    expect(ctx.wind.toward.value.x).toBeCloseTo(0, 5);
    expect(ctx.wind.toward.value.y).toBeCloseTo(-1, 5);
    expect(ctx.wind.strength.value).toBe(0);
    expect(ctx.wind.gust.value).toBe(0);

    setWind({ angle: Math.PI, context: ctx });
    expect(ctx.wind.toward.value.x).toBeCloseTo(-1, 5);
    expect(ctx.wind.toward.value.y).toBeCloseTo(0, 5);
  });

  it('integrates dust drift smoothly along live wind direction, gust, and sandstorm', () => {
    const scene = new THREE.Scene();
    const renderer = makeStubRenderer();
    const ctx = createLightingContext();
    const sky = createSky(scene, renderer, undefined, QUALITY_PRESETS.high, { context: ctx });
    const dust = createDust(scene, QUALITY_PRESETS.high, sky, { context: ctx });

    setWind({ direction: 0, strength: 1, gust: 1, context: ctx });
    dust.update(0.1);
    const x1 = dust.drift.value.x;
    expect(x1).toBeGreaterThan(0);
    expect(dust.drift.value.z).toBeCloseTo(0, 5);

    // Stronger gust + sandstorm accelerates downwind drift without jumping backwards.
    setWind({ direction: 90, strength: 1.5, gust: 1.5, context: ctx });
    sky.setSandstorm(1);
    dust.update(0.1);
    expect(dust.drift.value.x).toBeCloseTo(x1, 5);
    expect(dust.drift.value.z).toBeGreaterThan(x1 * 4);

    dust.dispose();
    sky.dispose();
  });
});

describe('0..1 sandstorm atmospheric control', () => {
  it('dims and pales the sun without compounding across setLight / setExposureScale / daylight calls', () => {
    const scene = new THREE.Scene();
    const renderer = makeStubRenderer();
    const ctx = createLightingContext();
    const sky = createSky(scene, renderer, undefined, QUALITY_PRESETS.high, { context: ctx, model: 'physical' });
    const daylight = createDaylight({ sky, renderer, hour: 14.3, minutes: 0, context: ctx });

    const baseIntensity = sky.sun.intensity;
    const baseColor = sky.sun.color.clone();

    sky.setSandstorm(1, { color: '#cfa06e' });
    expect(sky.sandstorm).toBe(1);
    expect(sky.uniforms.sandstorm.value).toBe(1);
    expect(sky.uniforms.sandstormColor.value.getHexString()).toBe('cfa06e');
    expect(sky.sun.intensity).toBeCloseTo(baseIntensity * (1 - SANDSTORM_DEFAULTS.sunDim), 4);
    expect(sky.sun.color.equals(baseColor)).toBe(false);

    // Re-applying daylight or exposure scale must not compound the dimming.
    const stormIntensity = sky.sun.intensity;
    daylight.apply();
    expect(sky.sun.intensity).toBeCloseTo(stormIntensity, 4);
    sky.setExposureScale(2);
    expect(sky.sun.intensity).toBeCloseTo(stormIntensity * 2, 4);
    sky.setExposureScale(1);
    expect(sky.sun.intensity).toBeCloseTo(stormIntensity, 4);

    // Returning sandstorm to 0 restores exact base sun intensity and colour.
    sky.setSandstorm(0);
    expect(sky.sandstorm).toBe(0);
    expect(sky.sun.intensity).toBeCloseTo(baseIntensity, 4);
    expect(sky.sun.color.r).toBeCloseTo(baseColor.r, 4);
    expect(sky.sun.color.g).toBeCloseTo(baseColor.g, 4);
    expect(sky.sun.color.b).toBeCloseTo(baseColor.b, 4);

    sky.dispose();
  });

  it('exposes rig.setWind, rig.wind, rig.setSandstorm, and rig.sandstorm cleanly', () => {
    const { rig } = makeTestRig();
    rig.setWind({ direction: 45, strength: 0.8, gust: 1.2 });
    expect(rig.wind.toward[0]).toBeCloseTo(Math.SQRT1_2, 4);
    expect(rig.wind.toward[1]).toBeCloseTo(Math.SQRT1_2, 4);
    expect(rig.wind.strength).toBeCloseTo(0.8);
    expect(rig.wind.gust).toBeCloseTo(1.2);

    rig.setSandstorm(0.65);
    expect(rig.sandstorm).toBeCloseTo(0.65);
    expect(rig.sky.uniforms.sandstorm.value).toBeCloseTo(0.65);

    rig.setSandstorm(5);
    expect(rig.sandstorm).toBe(1);
    rig.setSandstorm(-1);
    expect(rig.sandstorm).toBe(0);

    rig.dispose();
  });
});
