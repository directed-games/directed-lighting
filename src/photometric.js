// Next-tier Three.js r187 WebGPU lighting:
// - IES Photometric Lights (`THREE.IESSpotLight` + `IESLoader` + procedural IES profiles)
// - Projected Texture / Stained-Glass / Caustic Lights (`THREE.ProjectorLight`)
// - Forward+ Clustered Lighting (`ClusteredLighting`) for 50–1000+ simultaneous point/spot lights
import * as THREE from 'three/webgpu';
import { IESLoader } from 'three/addons/loaders/IESLoader.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { enableShadowLayer } from './shadows.js';

export const IES_PROFILES = ['sconce', 'downlight', 'gallery', 'streetlamp'];
export const PROJECTION_PATTERNS = ['stained-glass', 'caustics', 'blinds'];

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
