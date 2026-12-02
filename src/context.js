// Shared TSL uniform context for the lighting and shader pack.
// Every module accepts an optional `context` parameter and falls back to `defaultContext`,
// so simple single-scene apps work with zero boilerplate while multi-scene/multi-viewport apps
// can instantiate isolated contexts with `createLightingContext()`.
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { createColorGradeUniforms } from './grading.js';

export const DEFAULT_WIND_DIRECTION = [0.915, 0.403];

/** Creates an isolated set of TSL uniforms shared across sky, daylight, post, reflections, wind, and shaders. */
export function createLightingContext({ bloomStrength = 0.32, windToward = DEFAULT_WIND_DIRECTION } = {}) {
  return {
    /** Baked daylight scale/tint (`light`) and baked lamp/glowmap scale (`lamps`). */
    bakedLight: {
      light: uniform(new THREE.Color(1, 1, 1)),
      lamps: uniform(1),
    },
    /** Global surface shader toggles and hourly surface modifiers. */
    surface: {
      parallax: uniform(1),
      wind: uniform(1),
      detail: uniform(1),
      sunVisible: uniform(1),
      wet: uniform(0),
      rain: uniform(0),
      neon: uniform(1),
    },
    /** Hourly post-processing controls: LUT grade weights (day, dusk, night) and bloom strength. */
    hourly: {
      grades: uniform(new THREE.Vector3(1, 0, 0)),
      bloom: uniform(bloomStrength),
      bloomGain: uniform(1),
    },
    /** Upscaler mip bias uniforms (`scale` multiplies explicit gradients; `bias` feeds `.bias()`). */
    mip: {
      scale: uniform(1),
      bias: uniform(0),
    },
    /** Unified spatial wind uniforms (`toward` unit XZ, `strength` 0..1+, `gust` multiplier default 1). */
    wind: {
      toward: uniform(new THREE.Vector2(windToward[0], windToward[1])),
      strength: uniform(1),
      gust: uniform(1),
    },
    /** Live directional light state for foliage translucency and night-only emissive shaders. */
    sun: {
      dir: uniform(new THREE.Vector3(0, 1, 0)),
      strength: uniform(1),
      colour: uniform(new THREE.Color(1, 1, 1)),
      set: false,
    },
    /** Dithered LOD cross-fade eye and frame counter (shared across color and shadow passes). Written by `post.render()`. */
    fade: {
      eye: uniform(new THREE.Vector3()),
      frame: uniform(0),
    },
    /** RGB color multiplier injected into LightProbeGrid irradiance (see probeTint.js). */
    probeTint: uniform(new THREE.Color(1, 1, 1)),
    /** Live parametric color grading uniforms (temperature, tint, contrast, saturation, lift/gamma/gain). */
    liveGrade: createColorGradeUniforms(),
  };
}

/** Default shared context used when no explicit `context` is passed. */
export const defaultContext = createLightingContext();
