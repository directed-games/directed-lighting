// Next-tier Three.js r187 WebGPU lighting:
// - Physical Photometric Units, Camera EV100 & Pre-Exposure (`PHOTOMETRIC_REFS`, `createPreExposure`)
// - IES Photometric Lights (`THREE.IESSpotLight` + `IESLoader` + full ANSI/IES LM-63 Type C parser)
// - Projected Texture / Stained-Glass / Caustic Lights (`THREE.ProjectorLight`)
// - Forward+ Clustered Lighting (`ClusteredLighting`) & Dynamic Uniform Batching (`DynamicLighting`)
import * as THREE from 'three/webgpu';
import { IESLoader } from 'three/addons/loaders/IESLoader.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { DynamicLighting } from 'three/addons/lighting/DynamicLighting.js';
import { enableShadowLayer } from './shadows.js';

export const IES_PROFILES = ['sconce', 'downlight', 'gallery', 'streetlamp'];
export const PROJECTION_PATTERNS = ['stained-glass', 'caustics', 'blinds'];

/** Calibrated physical photometric reference values (lux, lumens, nits, and EV100). */
export const PHOTOMETRIC_REFS = {
  // Directional illuminance (lux = lm/m²)
  noonSunLux: 110000,
  daylightLux: 18000,
  overcastLux: 1000,
  goldenHourLux: 400,
  fullMoonLux: 0.25,
  // Omni luminous flux (lumens)
  lamp1000WLumens: 110000,
  bulb100WLumens: 1700,
  bulb60WLumens: 800,
  bulb25WLumens: 180,
  led4WLumens: 20,
  // Surface emissive luminance (nits = cd/m²)
  candleNits: 8,
  fluorescentTubeNits: 120,
  // Photographic camera EV100 baselines
  sunny16EV100: 14.97,
  overcastEV100: 11.0,
  interiorDaylightEV100: 6.0,
  nightStreetEV100: 1.0,
  moonlitEV100: -3.0,
  // IEEE 754 float16 safety ceiling
  fp16Max: 65504,
};

/** Computes photographic Exposure Value at ISO 100 from aperture (f-stop), shutter (seconds), and ISO. */
export function ev100FromCamera({ aperture = 16, shutter = 1 / 125, iso = 100 } = {}) {
  const N = Math.max(0.5, aperture);
  const t = Math.max(1e-6, shutter);
  const S = Math.max(1, iso);
  return Math.log2((N * N * 100) / (t * S));
}

/** Lagarde / Frostbite linear exposure multiplier H = 1 / (1.2 * 2^EV100) calibrated to 18% middle grey. */
export function exposureFromEV100(ev100) {
  return 1 / (1.2 * Math.pow(2, ev100));
}

/** Inverse of `exposureFromEV100`: returns EV100 for a linear exposure multiplier H. */
export function ev100FromExposure(exposure) {
  return Math.log2(1 / (1.2 * Math.max(1e-12, exposure)));
}

/** Approximate incident scene illuminance (lux at ISO 100) for a given EV100: E ≈ 2.5 * 2^EV100. */
export function illuminanceFromEV100(ev100) {
  return 2.5 * Math.pow(2, ev100);
}

/** Converts omnidirectional luminous flux (lumens) to isotropic luminous intensity (candela): cd = lm / (4π). */
export function lumensToCandela(lumens) {
  return lumens / (4 * Math.PI);
}

/** Converts isotropic luminous intensity (candela) to omnidirectional luminous flux (lumens): lm = cd * 4π. */
export function candelaToLumens(candela) {
  return candela * 4 * Math.PI;
}

/**
 * Photometric Pre-Exposure Controller:
 * Keeps physical light intensities (0.25 lx moonlight up to 120,000 lx noon sun) centered inside
 * FP16's high-precision mantissa band so RGBA16F render targets never overflow (>65,504) or underflow.
 * Supports both `'physical'` (EV100-driven pre-exposure) and `'artistic'` (normalized unity) modes
 * so stylized and photorealistic projects share one API.
 */
export function createPreExposure({
  mode = 'physical',
  ev100 = PHOTOMETRIC_REFS.sunny16EV100,
  fp16Ceiling = PHOTOMETRIC_REFS.fp16Max * 0.5,
} = {}) {
  let currentMode = mode === 'artistic' ? 'artistic' : 'physical';
  let currentEV = ev100;
  let prevPreExposure = currentMode === 'physical' ? exposureFromEV100(currentEV) : 1;
  let currentPreExposure = prevPreExposure;
  let cutFlag = false;

  return {
    get mode() { return currentMode; },
    setMode(next) {
      currentMode = next === 'artistic' ? 'artistic' : 'physical';
      currentPreExposure = currentMode === 'physical' ? exposureFromEV100(currentEV) : 1;
      prevPreExposure = currentPreExposure;
      cutFlag = true;
    },
    get ev100() { return currentEV; },
    get preExposure() { return currentPreExposure; },
    get previousPreExposure() { return prevPreExposure; },
    /** Residual exposure delta H_n / H_pre applied in final tone mapping (≈ 1.0 in steady state). */
    get residualExposure() {
      if (currentMode === 'artistic') return 1;
      return currentPreExposure / Math.max(1e-12, prevPreExposure);
    },
    get wasCut() { return cutFlag; },
    /** Updates target EV100 (or camera shutter/aperture/ISO) for the next frame. */
    setEV100(nextEV, { cut = false } = {}) {
      prevPreExposure = currentPreExposure;
      currentEV = nextEV;
      currentPreExposure = currentMode === 'physical' ? exposureFromEV100(currentEV) : 1;
      cutFlag = !!cut;
      if (cutFlag) prevPreExposure = currentPreExposure;
      return currentPreExposure;
    },
    setCamera({ aperture, shutter, iso, cut = false } = {}) {
      return this.setEV100(ev100FromCamera({ aperture, shutter, iso }), { cut });
    },
    /** Scales a physical light intensity (lux, cd, or nits) into FP16-safe pre-exposed radiance. */
    scaleIntensity(physicalValue) {
      const scaled = physicalValue * currentPreExposure;
      return Math.min(fp16Ceiling, Math.max(0, scaled));
    },
    /** Shifts an adapted EV value cleanly across a pre-exposure rescale factor `k`. */
    shiftAdaptedEV(adaptedEV, rescaleFactor) {
      return adaptedEV - Math.log2(Math.max(1e-12, rescaleFactor));
    },
    acknowledgeCut() { cutFlag = false; },
  };
}

/**
 * Full ANSI/IES LM-63-1991/2002/2019 Type C photometric parser supporting all four horizontal
 * symmetry modes: 0° (axial), 90° (quadrant), 180° (bilateral), and >180°..360° (asymmetric),
 * plus vertical spans (0–90°, 90–180°, 0–180°).
 *
 * Returns `{ metadata, symmetry, maxCandela, verticalAngles, horizontalAngles, texture1D, texture2D, dispose() }`
 * where `texture1D` (180×1) plugs directly into `THREE.IESSpotLight.iesMap` and `texture2D`
 * (`verticalSamples × horizontalSamples`) preserves full azimuthal Type C asymmetry.
 */
export function parseIESLM63(text, {
  verticalSamples = 180,
  horizontalSamples = 64,
  type = THREE.FloatType,
} = {}) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const metadata = {};
  let tiltIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('[')) {
      const close = trimmed.indexOf(']');
      if (close > 1) metadata[trimmed.slice(1, close).trim()] = trimmed.slice(close + 1).trim();
    } else if (/^TILT\s*=/i.test(trimmed)) {
      tiltIdx = i;
      break;
    }
  }
  if (tiltIdx < 0) {
    throw new Error('parseIESLM63: missing TILT= header line in IES photometric data.');
  }
  const tiltVal = lines[tiltIdx].split('=')[1]?.trim().toUpperCase() || 'NONE';
  let dataStart = tiltIdx + 1;
  if (tiltVal === 'INCLUDE') {
    // Skip 4 tilt descriptor lines (lamp-to-luminaire geometry, # pairs, angles, multipliers)
    dataStart += 4;
  }

  const nums = lines
    .slice(dataStart)
    .join(' ')
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);

  if (nums.length < 13 || nums.some((n) => Number.isNaN(n))) {
    throw new Error('parseIESLM63: malformed numeric block in IES photometric data.');
  }

  const lampCount = nums[0];
  const lumensPerLamp = nums[1];
  const multiplier = nums[2];
  const numVert = Math.round(nums[3]);
  const numHoriz = Math.round(nums[4]);
  const photometricType = Math.round(nums[5]); // 1 = Type C, 2 = Type B, 3 = Type A
  // nums[6]=unitsType, [7]=width, [8]=length, [9]=height, [10]=ballastFactor, [11]=futureUse, [12]=inputWatts
  const ballastFactor = nums[10] || 1;
  const scale = multiplier * ballastFactor;

  let cursor = 13;
  const verticalAngles = nums.slice(cursor, cursor + numVert); cursor += numVert;
  const horizontalAngles = nums.slice(cursor, cursor + numHoriz); cursor += numHoriz;

  const expectedValues = numVert * numHoriz;
  if (numVert < 2 || numHoriz < 1 || nums.length < cursor + expectedValues) {
    throw new Error(`parseIESLM63: expected ${expectedValues} candela values (${numVert}×${numHoriz}), got ${Math.max(0, nums.length - cursor)}.`);
  }

  // candela[h][v]
  const candela = [];
  let maxCandela = 0;
  for (let h = 0; h < numHoriz; h++) {
    const slice = new Float32Array(numVert);
    for (let v = 0; v < numVert; v++) {
      const val = Math.max(0, nums[cursor++] * scale);
      slice[v] = val;
      if (val > maxCandela) maxCandela = val;
    }
    candela.push(slice);
  }
  const invMax = maxCandela > 0 ? 1 / maxCandela : 1;

  // Determine ANSI/IES LM-63 Type C horizontal symmetry mode
  const lastH = horizontalAngles[numHoriz - 1];
  let symmetry = 'asymmetric';
  if (numHoriz === 1 || lastH <= 0) symmetry = 'axial';
  else if (lastH <= 90) symmetry = 'quadrant';
  else if (lastH <= 180) symmetry = 'bilateral';

  const foldAzimuth = (deg) => {
    const a = ((deg % 360) + 360) % 360;
    if (symmetry === 'axial') return horizontalAngles[0];
    if (symmetry === 'quadrant') {
      if (a <= 90) return a;
      if (a <= 180) return 180 - a;
      if (a <= 270) return a - 180;
      return 360 - a;
    }
    if (symmetry === 'bilateral') {
      return a <= 180 ? a : 360 - a;
    }
    return a;
  };

  const sampleLinear = (arr, target) => {
    if (target <= arr[0]) return [0, 0, 0];
    const last = arr.length - 1;
    if (target >= arr[last]) return [last, last, 0];
    let lo = 0, hi = last;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] <= target) lo = mid;
      else hi = mid;
    }
    const span = arr[hi] - arr[lo];
    return [lo, hi, span > 1e-6 ? (target - arr[lo]) / span : 0];
  };

  const sampleCandela = (vDeg, hDeg) => {
    // Outside measured vertical span (e.g. 0-90° downlight above 90°), irradiance is 0
    if (vDeg < verticalAngles[0] - 1e-3 || vDeg > verticalAngles[numVert - 1] + 1e-3) return 0;
    const [v0, v1, vt] = sampleLinear(verticalAngles, vDeg);
    const foldedH = foldAzimuth(hDeg);
    const [h0, h1, ht] = sampleLinear(horizontalAngles, foldedH);
    const c00 = candela[h0][v0];
    const c01 = candela[h0][v1];
    const c10 = candela[h1][v0];
    const c11 = candela[h1][v1];
    const c0 = c00 + (c01 - c00) * vt;
    const c1 = c10 + (c11 - c10) * vt;
    return (c0 + (c1 - c0) * ht) * invMax;
  };

  // Build 2D texture (verticalSamples × horizontalSamples) and azimuthally averaged 1D texture (180 × 1)
  const data2D = new Float32Array(verticalSamples * horizontalSamples);
  const data1D = new Float32Array(verticalSamples);
  for (let vi = 0; vi < verticalSamples; vi++) {
    const vDeg = (vi / Math.max(1, verticalSamples - 1)) * 180;
    let sum = 0;
    for (let hi = 0; hi < horizontalSamples; hi++) {
      const hDeg = (hi / horizontalSamples) * 360;
      const val = sampleCandela(vDeg, hDeg);
      data2D[hi * verticalSamples + vi] = val;
      sum += val;
    }
    data1D[vi] = sum / horizontalSamples;
  }

  const makeTex = (arr, w, h) => {
    const tex = new THREE.DataTexture(arr, w, h, THREE.RedFormat, type === THREE.HalfFloatType ? THREE.FloatType : type);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  };

  const texture1D = makeTex(data1D, verticalSamples, 1);
  const texture2D = makeTex(data2D, verticalSamples, horizontalSamples);

  return {
    metadata: { ...metadata, lampCount, lumensPerLamp, photometricType },
    symmetry,
    maxCandela,
    verticalAngles,
    horizontalAngles,
    texture1D,
    texture2D,
    sample: sampleCandela,
    dispose() {
      texture1D.dispose();
      texture2D.dispose();
    },
  };
}

/** Parses raw IES photometric text into a Three.js `DataTexture` ready for `IESSpotLight.iesMap`. */
export function parseIESProfile(text, { type = THREE.HalfFloatType } = {}) {
  const loader = new IESLoader();
  loader.type = type;
  return loader.parse(text);
}

/** Loads an `.ies` photometric profile from a URL into a `DataTexture` ready for `IESSpotLight.iesMap`. */
export async function loadIESProfile(url, { type = THREE.HalfFloatType } = {}) {
  const loader = new IESLoader();
  loader.type = type;
  return loader.loadAsync(url);
}

/**
 * Generates a realistic 180×1 procedural IES photometric angular lookup texture (`RedFormat`, `FloatType`)
 * matching `IESLoader`'s exact layout (X = vertical angle 0°..180°), so demos and scenes can use
 * `THREE.IESSpotLight` with zero external `.ies` asset files.
 */
export function makeProceduralIESTexture(profile = 'sconce') {
  const width = 180;
  const data = new Float32Array(width);
  for (let i = 0; i < width; i++) {
    const deg = i; // 0° straight down axis, 90° horizontal, 180° straight up
    let v = 0;
    if (profile === 'sconce') {
      // Classic architectural wall-washer with dramatic twin-scallop ribs and soft spill
      const primary = Math.exp(-((deg - 16) * (deg - 16)) / 240);
      const lobe = 0.72 * Math.exp(-((deg - 42) * (deg - 42)) / 180);
      const rim = 0.28 * Math.exp(-((deg - 66) * (deg - 66)) / 120);
      v = Math.min(1, primary + lobe + rim);
    } else if (profile === 'downlight') {
      // Recessed museum downlight: crisp central beam + soft secondary ring
      const core = Math.exp(-(deg * deg) / 360);
      const ring = 0.35 * Math.exp(-((deg - 34) * (deg - 34)) / 95);
      v = Math.min(1, core + ring);
    } else if (profile === 'gallery') {
      // Tight 22° track-spot with smooth cosine rolloff
      const t = Math.max(0, 1 - deg / 36);
      v = t * t * (3 - 2 * t);
    } else if (profile === 'streetlamp') {
      // Cobra-head roadway luminaire: wide batwing peaking around 55° with sharp cutoff at 80°
      const wing = Math.exp(-((deg - 52) * (deg - 52)) / 420);
      const under = 0.55 * Math.exp(-(deg * deg) / 900);
      const cutoff = deg > 78 ? Math.max(0, 1 - (deg - 78) / 10) : 1;
      v = Math.min(1, (wing + under) * cutoff);
    } else {
      const t = Math.max(0, 1 - deg / 60);
      v = t * t;
    }
    data[i] = Math.max(0, Math.min(1, v));
  }
  const tex = new THREE.DataTexture(data, width, 1, THREE.RedFormat, THREE.FloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a WebGPU `THREE.IESSpotLight` driven by an `.ies` profile texture (or procedural profile).
 */
export function createIESSpotLight(scene, {
  colour = '#ffcf94',
  intensity = 42,
  distance = 16,
  angle = Math.PI / 2.4,
  penumbra = 0.35,
  decay = 2,
  position = [0, 3.5, 0],
  target = [0, 0, 0],
  iesMap = null,
  iesProfile = 'sconce',
  castShadow = false,
  shadowMapSize = 1024,
  shadowBias = -0.0004,
  shadowNormalBias = 0.03,
} = {}) {
  const light = new THREE.IESSpotLight(colour, intensity, distance, angle, penumbra, decay);
  const ownedTexture = !iesMap ? makeProceduralIESTexture(iesProfile) : null;
  light.iesMap = iesMap || ownedTexture;
  light.position.set(position[0], position[1], position[2]);
  light.target.position.set(target[0], target[1], target[2]);
  light.castShadow = !!castShadow;
  if (light.castShadow) {
    light.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    light.shadow.bias = shadowBias;
    light.shadow.normalBias = shadowNormalBias;
    light.shadow.camera.near = 0.3;
    light.shadow.camera.far = Math.max(distance, 20);
    enableShadowLayer(light);
  }
  scene.add(light, light.target);
  light.target.updateMatrixWorld();

  let currentOwned = ownedTexture;
  return {
    light,
    setIntensity(v) { light.intensity = v; },
    setColour(c) { light.color.set(c); },
    setProfile(profileOrTex) {
      if (currentOwned) { currentOwned.dispose(); currentOwned = null; }
      if (typeof profileOrTex === 'string') {
        currentOwned = makeProceduralIESTexture(profileOrTex);
        light.iesMap = currentOwned;
      } else {
        light.iesMap = profileOrTex;
      }
    },
    dispose() {
      scene.remove(light, light.target);
      if (currentOwned) currentOwned.dispose();
    },
  };
}

/**
 * Generates a vibrant procedural RGBA color projection texture for `THREE.ProjectorLight`
 * (`'stained-glass'`, `'caustics'`, or `'blinds'`).
 */
export function makeProjectionTexture({ kind = 'stained-glass', size = 256 } = {}) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x / (size - 1)) * 2 - 1;
    const v = (y / (size - 1)) * 2 - 1;
    const r = Math.hypot(u, v);
    const a = Math.atan2(v, u);
    let R = 0, G = 0, B = 0;

    if (kind === 'stained-glass') {
      // Gothic cathedral rose window: rich amber gold, ruby crimson, cobalt sapphire & emerald petals
      const inDisc = r < 0.94;
      if (inDisc) {
        const ring = r < 0.24 ? 0 : r < 0.56 ? 1 : r < 0.84 ? 2 : 3;
        const petals = ring === 0 ? 6 : ring === 1 ? 8 : 12;
        const sector = Math.floor(((a + Math.PI) / (Math.PI * 2)) * petals);
        const spoke = Math.abs(Math.sin(a * petals * 0.5));
        const leadRing = Math.abs(r - 0.24) < 0.025 || Math.abs(r - 0.56) < 0.025 || Math.abs(r - 0.84) < 0.025 || r > 0.91;
        const leadSpoke = spoke < 0.08 && r > 0.1;
        if (leadRing || leadSpoke) {
          R = 14; G = 12; B = 18;
        } else if (ring === 0) {
          R = 255; G = 205; B = 90; // golden sun medallion
        } else if (ring === 1) {
          if (sector % 2 === 0) { R = 235; G = 52; B = 68; } // ruby crimson
          else { R = 255; G = 168; B = 58; } // warm amber
        } else if (ring === 2) {
          if (sector % 3 === 0) { R = 48; G = 115; B = 245; } // cobalt blue
          else if (sector % 3 === 1) { R = 250; G = 186; B = 72; } // honey gold
          else { R = 52; G = 192; B = 132; } // emerald glass
        } else {
          R = 210; G = 64; B = 96; // outer rose border
        }
        const vignette = Math.max(0, Math.min(1, (0.94 - r) * 8));
        R = Math.round(R * vignette);
        G = Math.round(G * vignette);
        B = Math.round(B * vignette);
      }
    } else if (kind === 'caustics') {
      const c1 = Math.sin(u * 14 + Math.cos(v * 11)) * Math.cos(v * 13 - Math.sin(u * 9));
      const c2 = Math.sin((u + v) * 16) * Math.sin((u - v) * 15);
      const ridge = Math.pow(Math.max(0, 1 - Math.abs(c1 * 0.6 + c2 * 0.4)), 3.2);
      const mask = Math.max(0, Math.min(1, (1 - r) * 4));
      R = Math.round(ridge * mask * 175);
      G = Math.round(ridge * mask * 235);
      B = Math.round(ridge * mask * 255);
    } else {
      // blinds
      const bar = Math.abs(Math.sin(v * Math.PI * 6)) > 0.34 ? 1 : 0.06;
      const edge = Math.max(0, Math.min(1, (1 - Math.max(Math.abs(u), Math.abs(v))) * 6));
      const lum = Math.round(bar * edge * 255);
      R = lum; G = Math.round(lum * 0.94); B = Math.round(lum * 0.85);
    }

    const idx = (y * size + x) * 4;
    data[idx] = R; data[idx + 1] = G; data[idx + 2] = B; data[idx + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a WebGPU `THREE.ProjectorLight` that projects a color texture or video (stained glass,
 * caustics, architectural gobos) onto geometry with optional real-time shadows.
 */
export function createProjectorLight(scene, {
  colour = '#ffffff',
  intensity = 140,
  distance = 32,
  angle = Math.PI / 5.5,
  penumbra = 0.25,
  decay = 2,
  aspect = 1,
  position = [0, 8, 0],
  target = [0, 0, 0],
  map = null,
  pattern = 'stained-glass',
  castShadow = false,
  shadowMapSize = 1024,
  shadowBias = -0.0004,
  shadowNormalBias = 0.03,
} = {}) {
  const light = new THREE.ProjectorLight(colour, intensity, distance, angle, penumbra, decay);
  const ownedTexture = !map ? makeProjectionTexture({ kind: pattern }) : null;
  light.map = map || ownedTexture;
  light.aspect = aspect;
  light.position.set(position[0], position[1], position[2]);
  light.target.position.set(target[0], target[1], target[2]);
  light.castShadow = !!castShadow;
  if (light.castShadow) {
    light.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    light.shadow.bias = shadowBias;
    light.shadow.normalBias = shadowNormalBias;
    light.shadow.camera.near = 0.5;
    light.shadow.camera.far = Math.max(distance, 30);
    enableShadowLayer(light);
  }
  scene.add(light, light.target);
  light.target.updateMatrixWorld();

  let currentOwned = ownedTexture;
  return {
    light,
    get texture() { return light.map; },
    setIntensity(v) { light.intensity = v; },
    setColour(c) { light.color.set(c); },
    setPattern(patternOrTex) {
      if (currentOwned) { currentOwned.dispose(); currentOwned = null; }
      if (typeof patternOrTex === 'string') {
        currentOwned = makeProjectionTexture({ kind: patternOrTex });
        light.map = currentOwned;
      } else {
        light.map = patternOrTex;
      }
    },
    dispose() {
      scene.remove(light, light.target);
      if (currentOwned) currentOwned.dispose();
    },
  };
}

/**
 * Enables Three.js r187 Forward+ Clustered Lighting on a `WebGPURenderer`, partitioning the
 * view frustum into a 3D cluster grid so scenes can evaluate 50–1000+ point and spot lights
 * in a single forward pass without per-pixel O(N) light loops.
 */
export function enableClusteredLighting(renderer, {
  maxLights = 1024,
  tileSize = 32,
  zSlices = 24,
  maxLightsPerCluster = 64,
} = {}) {
  const lighting = new ClusteredLighting(maxLights, tileSize, zSlices, maxLightsPerCluster);
  renderer.lighting = lighting;
  return lighting;
}

/**
 * Enables Three.js r187 `DynamicLighting` uniform batching on a `WebGPURenderer` (WebGPU & WebGL 2).
 * Batches modest dynamic directional/point/spot/hemisphere lights into fixed uniform arrays so adding
 * or removing lights at runtime triggers zero material shader recompilations.
 */
export function enableDynamicLighting(renderer) {
  const lighting = new DynamicLighting();
  renderer.lighting = lighting;
  return lighting;
}
