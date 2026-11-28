// Volumetric lighting, god rays, and half-res denoised 3D raymarched volumetric fog:
// - `createVolumetricFogVolume`: 3D raymarched `VolumeNodeMaterial` fog box reacting to live scene lights
//   and shadows, with Interleaved Gradient Noise (IGN) dithering, wind-drifting 3D FBM density,
//   height stratification, and soft box-edge fade.
// - `createVolumetricPass`: renders a `volumetricScene` at half resolution with scene-depth occlusion
//   and Gaussian denoising for crisp, banding-free shadowed volumetric fog beams.
// - `createGodraysEffect`: wraps Three.js r187 `GodraysNode` + `depthAwareBlur` + `depthAwareBlend`.
// - `createScreenSpaceGodrays`: universal CSM-compatible radial sun-shaft scatter.
import * as THREE from 'three/webgpu';
import {
  Fn, pass, uniform, vec2, vec3, float, screenUV, screenCoordinate, smoothstep, step, fract,
  positionLocal, time, texture3D,
} from 'three/tsl';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';
import { depthAwareBlur } from 'three/addons/tsl/display/depthAwareBlur.js';
import { depthAwareBlend } from 'three/addons/tsl/display/depthAwareBlend.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { WIND } from './wind.js';

export const VOLUMETRICS = {
  godrays: {
    steps: 48,
    density: 0.55,
    maxDensity: 0.45,
    distanceAttenuation: 2.0,
    resolutionScale: 0.5,
    edgeRadius: 2,
    edgeStrength: 2,
    strength: 0.65,
    radialSamples: 20,
    radialDecay: 0.94,
    radialWeight: 0.35,
  },
  volume: {
    steps: 24,
    density: 0.14,
    scattering: 1.0,
    noiseScale: 0.14,
    noiseSpeed: 0.08,
    heightFade: 0.4, // 0 = uniform box, 1 = denser toward bottom of volume
    edgeSoftness: 0.14,
    resolutionScale: 0.5,
    blurSigma: 2.0,
  },
};

// Lattice cells along one edge of the noise tile at its lowest octave. World-space noise frequencies
// are divided by this so one lattice cell of the texture matches one cell of procedural noise.
const NOISE_CELLS = 4;
const NOISE_OCTAVES = 3;

/**
 * Builds a seamless tiling 3D fractal noise texture (three octaves of periodic gradient noise, one byte
 * per voxel, 0.5 = neutral). One lookup replaces several octaves of procedural noise per raymarch step.
 */
export function makeNoiseTexture3D(size = 64) {
  // Deterministic integer hash of a lattice point, wrapped to `period` so the tile repeats seamlessly.
  const hash = (x, y, z, period, octave) => {
    let h = Math.imul(x % period, 374761393) ^ Math.imul(y % period, 668265263) ^ Math.imul(z % period, 2147483647) ^ Math.imul(octave + 1, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
  };
  // Perlin's 12 edge gradients (indexed 0..15).
  const grad = (h, x, y, z) => {
    const k = h & 15, u = k < 8 ? x : y, v = k < 4 ? y : (k === 12 || k === 14 ? x : z);
    return ((k & 1) === 0 ? u : -u) + ((k & 2) === 0 ? v : -v);
  };
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a, b, t) => a + (b - a) * t;
  const perlin = (x, y, z, period, octave) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi, u = fade(xf), v = fade(yf), w = fade(zf);
    const g = (dx, dy, dz) => grad(hash(xi + dx, yi + dy, zi + dz, period, octave), xf - dx, yf - dy, zf - dz);
    return lerp(
      lerp(lerp(g(0, 0, 0), g(1, 0, 0), u), lerp(g(0, 1, 0), g(1, 1, 0), u), v),
      lerp(lerp(g(0, 0, 1), g(1, 0, 1), u), lerp(g(0, 1, 1), g(1, 1, 1), u), v),
      w,
    );
  };

  const data = new Uint8Array(size * size * size);
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = 0, amplitude = 1, cells = NOISE_CELLS;
    for (let octave = 0; octave < NOISE_OCTAVES; octave++) {
      sum += perlin(x / size * cells, y / size * cells, z / size * cells, cells, octave) * amplitude;
      amplitude *= 0.5; cells *= 2;
    }
    data[(z * size + y) * size + x] = Math.round(Math.min(1, Math.max(0, sum * 0.5 + 0.5)) * 255);
  }
  const noise = new THREE.Data3DTexture(data, size, size, size);
  noise.name = 'tiling-noise-3d';
  noise.format = THREE.RedFormat;
  noise.type = THREE.UnsignedByteType;
  noise.minFilter = noise.magFilter = THREE.LinearFilter;
  noise.wrapS = noise.wrapT = noise.wrapR = THREE.RepeatWrapping;
  noise.unpackAlignment = 1;
  noise.needsUpdate = true;
  return noise;
}

let sharedNoise = null;
/** One noise texture shared by every fog volume that is not given its own. */
const sharedNoiseTexture = () => (sharedNoise || (sharedNoise = makeNoiseTexture3D()));

/**
 * True shadow-map raymarched god rays using Three.js r187 `GodraysNode` + `depthAwareBlur` + `depthAwareBlend`.
 * Note: requires a non-CSM shadow-casting `DirectionalLight` or `PointLight` (light.shadow.map populated).
 */
export function createGodraysEffect({
  colourNode,
  depthNode,
  camera,
  light,
  colour = null,
  config = VOLUMETRICS.godrays,
  resolutionScale = 1,
} = {}) {
  const C = { ...VOLUMETRICS.godrays, ...config };
  const gr = godrays(depthNode, camera, light);
  gr.raymarchSteps.value = C.steps;
  gr.density.value = C.density;
  gr.maxDensity.value = C.maxDensity;
  gr.distanceAttenuation.value = C.distanceAttenuation;
  gr.resolutionScale = C.resolutionScale * resolutionScale;

  const blurred = depthAwareBlur(gr, depthNode, camera, {
    edgeRadius: C.edgeRadius,
    edgeStrength: C.edgeStrength,
  });
  const strength = uniform(C.strength);
  const tint = uniform(colour ? new THREE.Color(colour) : light.color.clone());
  const output = depthAwareBlend(colourNode, blurred.mul(strength), depthNode, camera, {
    blendColor: tint,
    edgeRadius: C.edgeRadius,
    edgeStrength: C.edgeStrength,
  });
  return { node: output, godraysNode: gr, strength, tint };
}

/**
 * Universal screen-space radial sun-shaft god rays that work with CSM suns and any depth pass.
 * Call `update(camera, sunDir, sunColor, sunShown)` each frame before rendering.
 */
export function createScreenSpaceGodrays({
  depthNode,
  config = VOLUMETRICS.godrays,
} = {}) {
  const C = { ...VOLUMETRICS.godrays, ...config };
  const sunUV = uniform(new THREE.Vector2(0.5, 0.5));
  const sunColor = uniform(new THREE.Color('#ffc796'));
  const visibility = uniform(0);
  const strength = uniform(C.strength);
  const samples = Math.max(8, Math.min(32, C.radialSamples || 20));

  const shaftNode = Fn(() => {
    const delta = screenUV.sub(sunUV).div(float(samples)).mul(0.85);
    const coord = screenUV.toVar();
    const illum = float(1.0).toVar();
    const accum = float(0.0).toVar();
    for (let i = 0; i < samples; i++) {
      coord.subAssign(delta);
      const d = depthNode.sample(coord.clamp(0.001, 0.999)).r;
      const open = step(0.9995, d);
      accum.addAssign(open.mul(illum).mul(C.radialWeight / samples));
      illum.mulAssign(C.radialDecay);
    }
    const radialFade = float(1).sub(smoothstep(0.0, 1.15, screenUV.sub(sunUV).length()));
    return sunColor.mul(accum.mul(radialFade).mul(visibility).mul(strength));
  })();

  const proj = new THREE.Vector3(), camDir = new THREE.Vector3();
  function update(camera, sunDir, color, sunShown = 1) {
    camera.getWorldDirection(camDir);
    const facing = camDir.dot(sunDir);
    if (facing <= 0.05 || sunShown <= 0.01) {
      visibility.value = 0;
      return;
    }
    proj.copy(camera.position).addScaledVector(sunDir, 1000).project(camera);
    sunUV.value.set(proj.x * 0.5 + 0.5, 0.5 - proj.y * 0.5);
    if (color) sunColor.value.copy(color);
    visibility.value = THREE.MathUtils.smoothstep(facing, 0.05, 0.55) * sunShown;
  }

  return { node: shaftNode, strength, sunUV, sunColor, visibility, update };
}

/**
 * 3D raymarched volumetric fog volume (`THREE.VolumeNodeMaterial`) bounded to a world-space box.
 * Uses Interleaved Gradient Noise dithering (`offsetNode`) and wind-drifting fractal density read from
 * a tiling 3D noise texture (`noise`, shared by default; see `makeNoiseTexture3D`)
 * so shadowed light shafts from sun, spotlights, and point lights carve cleanly through the mist.
 */
export function createVolumetricFogVolume({
  size = [20, 8, 20],
  position = [0, 4, 0],
  colour = '#d8e4f0',
  config = VOLUMETRICS.volume,
  lightsNode = null,
  wind = WIND,
  noise = null,
} = {}) {
  const C = { ...VOLUMETRICS.volume, ...config };
  const noiseTexture = noise || sharedNoiseTexture();
  // Fractal noise in 0..1 at world frequency `scale`: one texture lookup per call. The explicit mip
  // level is required because implicit-derivative sampling is not allowed inside the raymarch loop.
  const fractal = (at, scale) => texture3D(noiseTexture, at.mul(scale / NOISE_CELLS), 0).r;
  const density = uniform(C.density);
  const material = new THREE.VolumeNodeMaterial();
  material.steps = C.steps;

  // Screen-space Interleaved Gradient Noise dithers raymarch start offset to eliminate step banding.
  const p = screenCoordinate.xy;
  material.offsetNode = fract(fract(p.x.mul(0.06711056).add(p.y.mul(0.00583715))).mul(52.9829189));

  const half = vec3(size[0] * 0.5, size[1] * 0.5, size[2] * 0.5);
  const driftVec = vec3(wind.toward[0] * C.noiseSpeed, C.noiseSpeed * 0.12, wind.toward[1] * C.noiseSpeed);
  const soft = Math.max(0.02, C.edgeSoftness ?? 0.14);

  material.scatteringNode = ({ positionRay }) => {
    // Two lookups of a baked fractal texture; evaluating the same octaves procedurally at every
    // raymarch step was about a quarter of the frame.
    const n1 = fractal(positionRay.sub(driftVec.mul(time).div(C.noiseScale)), C.noiseScale);
    const n2 = fractal(positionRay.add(vec3(0, time.mul(0.04 / (C.noiseScale * 2.3)), 0)), C.noiseScale * 2.3);
    const cloud = n1.mul(0.7).add(n2.mul(0.3));
    // Soft normalized box fade (local coords run -half..+half)
    const rel = positionLocal.div(half).abs();
    const edge = float(1).sub(smoothstep(float(1 - soft), float(1.0), rel.x.max(rel.y).max(rel.z)));
    // Optional height stratification (denser near ground)
    const normY = positionLocal.y.div(half.y).mul(0.5).add(0.5).clamp(0, 1);
    const strat = float(1).sub(normY.mul(C.heightFade));
    return density.mul(cloud.mul(0.75).add(0.25)).mul(edge).mul(strat).mul(C.scattering);
  };

  material.color = new THREE.Color(colour);
  if (lightsNode) material.lightsNode = lightsNode;
  material.userData.trace = false;

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  mesh.position.set(position[0], position[1], position[2]);
  mesh.name = 'volumetric-fog';
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  return {
    mesh,
    material,
    density,
    setDepthNode(depthNode) { material.depthNode = depthNode; },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * Half-resolution denoised volumetric lighting pass:
 * binds the main scene's depth texture onto every `VolumeNodeMaterial` in `volumetricScene`
 * so rays terminate cleanly at solid geometry, raymarches at `resolutionScale`, and smooths
 * step noise with Gaussian blur before compositing.
 */
export function createVolumetricPass({
  volumetricScene,
  sceneDepthNode,
  camera,
  renderScale = 1,
  resolutionScale = VOLUMETRICS.volume.resolutionScale,
  blurSigma = VOLUMETRICS.volume.blurSigma,
  intensity = 1.0,
} = {}) {
  volumetricScene.traverse((o) => {
    if (o.isMesh && o.material && o.material.isVolumeNodeMaterial) {
      o.material.depthNode = sceneDepthNode;
    }
  });
  const volPass = pass(volumetricScene, camera, { samples: 0 });
  volPass.setResolutionScale(resolutionScale * renderScale);
  const raw = volPass.getTextureNode('output');
  const denoised = blurSigma > 0 ? gaussianBlur(raw, vec2(1, 1), blurSigma) : raw;
  const uIntensity = uniform(intensity);
  return {
    volPass,
    node: denoised.mul(uIntensity),
    intensity: uIntensity,
  };
}
