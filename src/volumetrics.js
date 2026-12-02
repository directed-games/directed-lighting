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
  Fn, If, Loop, pass, uniform, uniformArray, vec2, vec3, vec4, ivec3, uvec3, float, int, uint,
  screenUV, screenCoordinate, smoothstep, step, fract, exp, log, max, min, abs, dot, pow, mix, normalize, clamp,
  positionLocal, positionWorld, normalWorld, cameraPosition, time, texture3D, texture3DLoad, textureStore,
  instanceIndex, perspectiveDepthToViewZ, interleavedGradientNoise, rtt, textureSize,
} from 'three/tsl';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';
import { depthAwareBlur } from 'three/addons/tsl/display/depthAwareBlur.js';
import { depthAwareBlend } from 'three/addons/tsl/display/depthAwareBlend.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { WIND } from './wind.js';
import { defaultContext } from './context.js';
import { hasCompute } from './renderer.js';

export const VOLUMETRICS = {
  godrays: {
    steps: 48,
    density: 0.55,
    maxDensity: 0.45,
    distanceAttenuation: 2.0,
    resolutionScale: 0.5,
    edgeRadius: 2,
    edgeStrength: 2,
    blurSharpness: 2,
    blurRadius: 1,
    // Light intensity at which raymarched rays reach full strength; they fade linearly below it.
    fullIntensity: 3,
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
  froxel: {
    width: 128,
    height: 72,
    depth: 64,
    near: 0.5,
    far: 120,
    density: 0.018,
    heightFalloff: 0.12,
    baseHeight: 0,
    anisotropy: 0.62, // Henyey-Greenstein g in [-0.9, 0.9]
    scattering: 1.0,
    extinction: 1.15,
    ambientIntensity: 0.25,
    sunIntensity: 1.4,
    noiseStrength: 0.35,
    noiseScale: 0.08,
    hysteresis: 0.85,
  },
  beam: {
    length: 14,
    topRadius: 0.25,
    bottomRadius: 3.4,
    opacity: 0.28,
    fresnelPower: 2.2,
    attenuationPower: 1.6,
    noiseScale: 0.35,
    noiseSpeed: 0.18,
    noiseAmount: 0.3,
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

  // `depthAwareBlur` is one 5-tap bilateral pass along a texel step and reads its input with
  // `.sample()`, so each pass is rendered to a texture at the god-ray resolution before the next.
  const grScale = gr.resolutionScale;
  const toTexture = (node, scale) => rtt(node, null, null, { resolutionScale: scale });
  const rays = gr.getTextureNode();
  const texel = vec2(1).div(vec2(textureSize(rays)));
  const blurH = toTexture(vec4(depthAwareBlur(rays, depthNode, vec2(texel.x, 0), camera, C.blurSharpness, C.blurRadius)), grScale);
  const strength = uniform(C.strength);
  // Strength scales the blend weight (the red channel `depthAwareBlend` reads), not the tint: a
  // strength of zero must leave the scene untouched, not mix it towards black.
  // `gain` follows the sun each frame (see `update`). The weight is a `mix` factor, so it is clamped:
  // above 1 it would push bright HDR pixels negative.
  const gain = uniform(1);
  const blurV = toTexture(vec4(depthAwareBlur(blurH, depthNode, vec2(0, texel.y), camera, C.blurSharpness, C.blurRadius).mul(strength).mul(gain).clamp(0, 1)), grScale);
  const tint = uniform(colour ? new THREE.Color(colour) : light.color.clone());
  // `depthAwareBlend` calls `textureSize()` and `.sample()` on the scene colour too.
  const base = colourNode.isTextureNode ? colourNode : toTexture(colourNode, resolutionScale);
  const output = depthAwareBlend(base, blurV, depthNode, camera, {
    blendColor: tint,
    edgeRadius: C.edgeRadius,
    edgeStrength: C.edgeStrength,
  });
  /**
   * Call each frame, like the screen-space controller: the tint takes the sun colour (unless an
   * explicit `colour` was given), and the rays fade with the light's intensity and vanish while the
   * sun is not shown. `GodraysNode` itself only marches the shadow map, so without this the rays
   * would keep the colour and strength the light had at creation through the whole day.
   */
  function update(_camera, _sunDir, sunColour = null, sunShown = 1) {
    if (!colour) tint.value.copy(sunColour || light.color);
    const reach = C.fullIntensity > 0 ? Math.min(1, Math.max(0, light.intensity / C.fullIntensity)) : 1;
    gain.value = reach * Math.min(1, Math.max(0, sunShown));
  }
  return { node: output, godraysNode: gr, strength, tint, gain, update };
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
    const gain = visibility.mul(strength);
    const radialFade = float(1).sub(smoothstep(0.0, 1.15, screenUV.sub(sunUV).length()));
    const accum = float(0.0).toVar();
    If(gain.mul(radialFade).greaterThan(0.001), () => {
      const delta = screenUV.sub(sunUV).div(float(samples)).mul(0.85);
      const coord = screenUV.toVar();
      const illum = float(1.0).toVar();
      for (let i = 0; i < samples; i++) {
        coord.subAssign(delta);
        const d = depthNode.sample(coord.clamp(0.001, 0.999)).r;
        const open = step(0.9995, d);
        accum.addAssign(open.mul(illum).mul(C.radialWeight / samples));
        illum.mulAssign(C.radialDecay);
      }
    });
    return sunColor.mul(accum.mul(radialFade).mul(gain));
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
  context: ctx = defaultContext,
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
  const liveWind = ctx && ctx.wind ? ctx.wind.toward : vec2(wind.toward[0], wind.toward[1]);
  const driftVec = vec3(liveWind.x.mul(C.noiseSpeed), float(C.noiseSpeed * 0.12), liveWind.y.mul(C.noiseSpeed));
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

/**
 * Lightweight cross-backend Volumetric Light Beam cone mesh (works on both WebGPU and WebGL 2
 * with zero compute shaders). Features Fresnel rim softening, smooth tip/base longitudinal fade,
 * camera-inside-cone attenuation, scrolling 3D dust turbulence, and `attachTo(spotLight)` syncing.
 */
export function createVolumetricLightBeam(scene, {
  colour = '#ffdca8',
  length = VOLUMETRICS.beam.length,
  topRadius = VOLUMETRICS.beam.topRadius,
  bottomRadius = VOLUMETRICS.beam.bottomRadius,
  opacity = VOLUMETRICS.beam.opacity,
  fresnelPower = VOLUMETRICS.beam.fresnelPower,
  attenuationPower = VOLUMETRICS.beam.attenuationPower,
  noiseScale = VOLUMETRICS.beam.noiseScale,
  noiseSpeed = VOLUMETRICS.beam.noiseSpeed,
  noiseAmount = VOLUMETRICS.beam.noiseAmount,
  position = [0, 6, 0],
  target = [0, 0, 0],
  radialSegments = 32,
  noise = null,
} = {}) {
  const noiseTex = noise || sharedNoiseTexture();
  // Open-ended truncated cone extending along -Y from apex (y=0) to base (y=-length)
  const geom = new THREE.CylinderGeometry(topRadius, bottomRadius, length, radialSegments, 1, true);
  geom.translate(0, -length * 0.5, 0);

  const uColour = uniform(new THREE.Color(colour));
  const uOpacity = uniform(opacity);
  const uFresnel = uniform(fresnelPower);
  const uAtten = uniform(attenuationPower);
  const uNoiseAmt = uniform(noiseAmount);

  const beamAlpha = Fn(() => {
    const N = normalWorld.normalize();
    const toCam = cameraPosition.sub(positionWorld);
    const camDist = toCam.length();
    const V = toCam.div(camDist.max(1e-4));

    // Soft grazing silhouette fade (zero hard cone edges)
    const ndotv = abs(dot(N, V));
    const fresnel = pow(ndotv.clamp(0, 1), uFresnel.max(0.25));

    // Smooth fade from emitter tip (0) to far end (1), plus soft start cap fade
    const along = clamp(positionLocal.y.negate().div(float(Math.max(1e-3, length))), 0, 1);
    const tipFade = smoothstep(0.0, 0.08, along);
    const endFade = pow(float(1).sub(along).max(0), uAtten.max(0.25));

    // Fade smoothly when camera approaches or enters the beam
    const camFade = smoothstep(0.35, 2.2, camDist);

    // Scrolling 3D dust mote turbulence
    const nPos = positionWorld.mul(noiseScale / NOISE_CELLS).add(vec3(0, time.mul(noiseSpeed * 0.25), time.mul(noiseSpeed * 0.15)));
    const dust = texture3D(noiseTex, nPos, 0).r;
    const dustMod = mix(float(1), dust.mul(1.25).add(0.25), uNoiseAmt);

    return uOpacity.mul(fresnel).mul(tipFade).mul(endFade).mul(camFade).mul(dustMod);
  })();

  const material = new THREE.MeshBasicNodeMaterial({
    name: 'volumetric-light-beam',
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  material.colorNode = vec4(uColour, 1);
  material.opacityNode = beamAlpha;
  material.userData.trace = false;

  const mesh = new THREE.Mesh(geom, material);
  mesh.name = 'volumetric-light-beam';
  mesh.renderOrder = 15;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData.trace = false;

  const up = new THREE.Vector3(0, -1, 0);
  const dir = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  function aimAt(from, to) {
    mesh.position.set(from[0], from[1], from[2]);
    dir.set(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    if (dir.lengthSq() > 1e-6) {
      dir.normalize();
      quat.setFromUnitVectors(up, dir);
      mesh.quaternion.copy(quat);
    }
  }
  aimAt(position, target);
  if (scene) scene.add(mesh);

  const tmpPos = new THREE.Vector3(), tmpTarget = new THREE.Vector3();
  return {
    mesh,
    material,
    colour: uColour,
    opacity: uOpacity,
    aimAt,
    /** Syncs beam origin, aim direction, colour, and cone scale to a `THREE.SpotLight` or `ProjectorLight`. */
    attachTo(spotLight) {
      if (!spotLight) return;
      spotLight.getWorldPosition(tmpPos);
      if (spotLight.target) spotLight.target.getWorldPosition(tmpTarget);
      else tmpTarget.copy(tmpPos).add(new THREE.Vector3(0, -1, 0));
      aimAt([tmpPos.x, tmpPos.y, tmpPos.z], [tmpTarget.x, tmpTarget.y, tmpTarget.z]);
      uColour.value.copy(spotLight.color);
      const reach = spotLight.distance > 0 ? spotLight.distance : length;
      const spread = Math.tan(Math.min(Math.PI * 0.45, spotLight.angle || Math.PI / 5)) * reach;
      const scaleY = reach / Math.max(1e-3, length);
      const scaleXZ = spread / Math.max(1e-3, bottomRadius);
      mesh.scale.set(scaleXZ, scaleY, scaleXZ);
    },
    dispose() {
      if (mesh.parent) mesh.parent.remove(mesh);
      geom.dispose();
      material.dispose();
    },
  };
}

/**
 * 3-Pass WebGPU Compute Froxel Volumetric Fog (Wronski / Hillaire frustum-aligned 3D grid)
 * powered by Three.js r187 `Storage3DTexture`:
 * - Pass 1 (Media Injection): global exponential height fog + scrolling 3D noise + up to 4 local density spheres.
 * - Pass 2 (Scattering + Temporal Blend): Henyey-Greenstein sun + ambient sky scattering with IGN Z-jitter.
 * - Pass 3 (Front-to-Back Integration): Beer-Lambert transmittance + accumulated in-scattered radiance.
 *
 * Gracefully degrades to a zero-cost pass-through (`supported: false`) on WebGL 2 backends without compute.
 */
export function createFroxelVolumetricFog(renderer, config = {}) {
  const C = { ...VOLUMETRICS.froxel, ...config };
  const supported = hasCompute(renderer);

  const uDensity = uniform(C.density);
  const uHeightFalloff = uniform(C.heightFalloff);
  const uBaseHeight = uniform(C.baseHeight);
  const uAnisotropy = uniform(C.anisotropy);
  const uScattering = uniform(C.scattering);
  const uExtinction = uniform(C.extinction);
  const uAmbient = uniform(new THREE.Color('#7a92b0').multiplyScalar(C.ambientIntensity));
  const uSunDir = uniform(new THREE.Vector3(0.4, 0.7, 0.5).normalize());
  const uSunColor = uniform(new THREE.Color('#ffd4a8').multiplyScalar(C.sunIntensity));
  const uNear = uniform(C.near);
  const uFar = uniform(C.far);
  const uNoiseStrength = uniform(C.noiseStrength);
  const uHysteresis = uniform(C.hysteresis);
  const uFrame = uniform(0);
  const uInvProj = uniform(new THREE.Matrix4());
  const uCamWorld = uniform(new THREE.Matrix4());
  const uCamPos = uniform(new THREE.Vector3());
  // Up to 4 local spherical density volumes: vec4(x, y, z, radius) + density weight
  const MAX_LOCAL = 4;
  const localSpheres = Array.from({ length: MAX_LOCAL }, () => new THREE.Vector4(0, 0, 0, 0));
  const localDensities = Array.from({ length: MAX_LOCAL }, () => 0);
  const uLocalSpheres = uniformArray(localSpheres, 'vec4');
  const uLocalDensities = uniformArray(localDensities, 'float');

  if (!supported) {
    return {
      supported: false,
      config: C,
      uniforms: { density: uDensity, anisotropy: uAnisotropy, sunColor: uSunColor, ambient: uAmbient },
      setLocalVolume() {},
      update() {},
      sampleNode() { return { scatter: vec3(0), transmittance: float(1) }; },
      applyTo(colourNode) { return colourNode; },
      computeNodes: [],
      dispose() {},
    };
  }

  const W = C.width, H = C.height, D = C.depth;
  const make3D = (name) => {
    const t = new THREE.Storage3DTexture(W, H, D);
    t.name = name;
    t.type = THREE.HalfFloatType;
    t.format = THREE.RGBAFormat;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
    return t;
  };

  const mediaTex = make3D('Froxel.Media');
  // Ping-pong scatter textures + pre-built paired compute kernels avoid both WebGPU read/write
  // binding conflicts and per-frame BindGroup churn (#33005).
  const scatterA = make3D('Froxel.ScatterA');
  const scatterB = make3D('Froxel.ScatterB');
  const integratedTex = make3D('Froxel.Integrated');
  const noiseTex = sharedNoiseTexture();

  const totalFroxels = W * H * D;
  const totalColumns = W * H;

  // Exponential slice depth: z(i) = near * (far / near)^(i / D)
  const sliceDepthAt = (zF) => uNear.mul(pow(uFar.div(uNear.max(0.01)), zF.div(float(D))));
  const froxelWorldPos = (xF, yF, zF) => {
    const ndcX = xF.div(float(W)).mul(2).sub(1);
    const ndcY = float(1).sub(yF.div(float(H)).mul(2));
    const clip = vec4(ndcX, ndcY, float(0.5), float(1));
    const viewRay = uInvProj.mul(clip);
    const viewDir = viewRay.xyz.div(viewRay.w.max(1e-5));
    const linearZ = sliceDepthAt(zF);
    const viewPos = viewDir.mul(linearZ.div(abs(viewDir.z).max(1e-4)));
    return uCamWorld.mul(vec4(viewPos, float(1))).xyz;
  };

  // Pass 1: Media Injection (scattering rgb = density * scattering, a = extinction)
  const injectCompute = Fn(() => {
    If(instanceIndex.lessThan(uint(totalFroxels)), () => {
      const idx = instanceIndex;
      const xy = uint(W * H);
      const z = idx.div(xy);
      const rem = idx.mod(xy);
      const y = rem.div(uint(W));
      const x = rem.mod(uint(W));

      const jitter = interleavedGradientNoise(vec2(float(x), float(y)).add(uFrame.mul(5.588238)));
      const worldP = froxelWorldPos(float(x).add(0.5), float(y).add(0.5), float(z).add(jitter));

      const hFactor = exp(max(float(0), worldP.y.sub(uBaseHeight)).mul(uHeightFalloff).negate());
      const nSample = texture3D(noiseTex, worldP.mul(C.noiseScale / NOISE_CELLS).add(vec3(time.mul(0.015), 0, time.mul(0.01))), 0).r;
      const noiseMod = mix(float(1), nSample.mul(1.4).add(0.3), uNoiseStrength);
      const rho = uDensity.mul(hFactor).mul(noiseMod).toVar();

      for (let i = 0; i < MAX_LOCAL; i++) {
        const sp = uLocalSpheres.element(i);
        const ld = uLocalDensities.element(i);
        const rad = sp.w.max(1e-4);
        const d = worldP.sub(sp.xyz).length();
        const inside = smoothstep(rad, rad.mul(0.3), d).mul(step(0.001, sp.w));
        rho.addAssign(ld.mul(inside));
      }

      const sigmaS = rho.mul(uScattering);
      const sigmaT = rho.mul(uExtinction);
      textureStore(mediaTex, uvec3(x, y, z), vec4(sigmaS, sigmaS, sigmaS, sigmaT));
    });
  })().compute(totalFroxels).setName('Froxel.Inject');

  // Pass 2: Light Scattering (Henyey-Greenstein phase + ambient + ping-pong temporal blend)
  const makeScatterCompute = (prevTex, dstTex, label) => Fn(() => {
    If(instanceIndex.lessThan(uint(totalFroxels)), () => {
      const idx = instanceIndex;
      const xy = uint(W * H);
      const z = idx.div(xy);
      const rem = idx.mod(xy);
      const y = rem.div(uint(W));
      const x = rem.mod(uint(W));
      const coords = ivec3(int(x), int(y), int(z));

      const media = texture3DLoad(mediaTex, coords);
      const sigmaS = media.r;
      const sigmaT = media.a;

      const worldP = froxelWorldPos(float(x).add(0.5), float(y).add(0.5), float(z).add(0.5));
      const viewDir = normalize(worldP.sub(uCamPos));
      const cosTheta = dot(viewDir, uSunDir);
      const g = uAnisotropy.clamp(-0.9, 0.9);
      const g2 = g.mul(g);
      const phase = float(1 / (4 * Math.PI)).mul(float(1).sub(g2)).div(pow(float(1).add(g2).sub(g.mul(2).mul(cosTheta)).max(1e-4), 1.5));

      const inScatter = uSunColor.mul(phase).add(uAmbient).mul(sigmaS);
      const prev = texture3DLoad(prevTex, coords);
      const blended = mix(inScatter, prev.rgb, uHysteresis);
      textureStore(dstTex, uvec3(x, y, z), vec4(blended, sigmaT));
    });
  })().compute(totalFroxels).setName(label);

  const scatterAtoB = makeScatterCompute(scatterA, scatterB, 'Froxel.ScatterAB');
  const scatterBtoA = makeScatterCompute(scatterB, scatterA, 'Froxel.ScatterBA');

  // Pass 3: Front-to-back Beer-Lambert accumulation along each (x, y) column
  const makeIntegrateCompute = (srcTex, label) => Fn(() => {
    If(instanceIndex.lessThan(uint(totalColumns)), () => {
      const idx = instanceIndex;
      const y = idx.div(uint(W));
      const x = idx.mod(uint(W));

      const accum = vec3(0).toVar();
      const transmittance = float(1).toVar();

      Loop(D, ({ i }) => {
        const z0 = sliceDepthAt(float(i));
        const z1 = sliceDepthAt(float(i).add(1));
        const dz = max(z1.sub(z0), float(0.01));

        const s = texture3DLoad(srcTex, ivec3(int(x), int(y), int(i)));
        const sigmaT = max(s.a, float(0));
        const stepTrans = exp(sigmaT.mul(dz).negate());
        const sliceScatter = s.rgb.mul(float(1).sub(stepTrans)).div(max(sigmaT, float(1e-5)));

        accum.addAssign(transmittance.mul(sliceScatter));
        transmittance.mulAssign(stepTrans);
        textureStore(integratedTex, uvec3(x, y, uint(i)), vec4(accum, transmittance));
      });
    });
  })().compute(totalColumns).setName(label);

  const integrateA = makeIntegrateCompute(scatterA, 'Froxel.IntegrateA');
  const integrateB = makeIntegrateCompute(scatterB, 'Froxel.IntegrateB');

  const computeNodes = [injectCompute, scatterAtoB, scatterBtoA, integrateA, integrateB];
  const uCamNear = uniform(0.1);
  const uCamFar = uniform(1000);
  let frame = 0;

  function setLocalVolume(slot, { position = [0, 0, 0], radius = 0, density = 0 } = {}) {
    if (slot < 0 || slot >= MAX_LOCAL) return;
    localSpheres[slot].set(position[0], position[1], position[2], radius);
    localDensities[slot] = density;
  }

  function update(activeRenderer, camera, {
    sunDir = null,
    sunColor = null,
    ambientColor = null,
    cut = false,
  } = {}) {
    if (!activeRenderer || !camera) return;
    camera.updateMatrixWorld();
    uInvProj.value.copy(camera.projectionMatrixInverse);
    uCamWorld.value.copy(camera.matrixWorld);
    camera.getWorldPosition(uCamPos.value);
    uCamNear.value = camera.near;
    uCamFar.value = camera.far;
    if (sunDir) uSunDir.value.copy(sunDir).normalize();
    if (sunColor) uSunColor.value.copy(sunColor).multiplyScalar(C.sunIntensity);
    if (ambientColor) uAmbient.value.copy(ambientColor).multiplyScalar(C.ambientIntensity);
    uHysteresis.value = cut || frame === 0 ? 0 : C.hysteresis;
    const ping = (frame % 2) === 0;
    uFrame.value = (frame++ % 64);
    activeRenderer.compute(
      ping ? [injectCompute, scatterAtoB, integrateB] : [injectCompute, scatterBtoA, integrateA],
    );
  }

  function sampleNode(depthNode) {
    const viewZ = perspectiveDepthToViewZ(depthNode, uCamNear, uCamFar).negate();
    const logRatio = log(max(viewZ, uNear).div(uNear.max(0.01))).div(log(uFar.div(uNear.max(0.01))).max(1e-4));
    const uvw = vec3(screenUV.x, screenUV.y, clamp(logRatio, 0, 1));
    const sampled = texture3D(integratedTex, uvw, 0);
    return { scatter: sampled.rgb, transmittance: sampled.a };
  }

  function applyTo(colourNode, depthNode) {
    const { scatter, transmittance } = sampleNode(depthNode);
    return vec4(colourNode.rgb.mul(transmittance).add(scatter), colourNode.a);
  }

  return {
    supported: true,
    config: C,
    textures: { media: mediaTex, scatterA, scatterB, integrated: integratedTex },
    computeNodes,
    uniforms: {
      density: uDensity,
      heightFalloff: uHeightFalloff,
      baseHeight: uBaseHeight,
      anisotropy: uAnisotropy,
      scattering: uScattering,
      extinction: uExtinction,
      sunColor: uSunColor,
      ambient: uAmbient,
      noiseStrength: uNoiseStrength,
      hysteresis: uHysteresis,
    },
    setLocalVolume,
    update,
    sampleNode,
    applyTo,
    dispose() {
      mediaTex.dispose();
      scatterA.dispose();
      scatterB.dispose();
      integratedTex.dispose();
    },
  };
}
