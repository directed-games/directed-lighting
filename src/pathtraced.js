// Standalone WebGPU path-traced reference renderer built on `three-gpu-pathtracer/webgpu`:
// traces any Three.js scene under the live `sky` dome (rendered to an equirectangular float map)
// and live `sky.sun`, composites the exact same height fog from a depth pass + optional spatial
// `DenoiseNode` filter + selective bloom + `displayOf()` tone mapping, 3D LUT color grade, and
// vignette — PLUS an interactive Split-Screen Wipe comparing real-time raster vs path-traced!
//
// Any node material can supply a `material.userData.trace` stand-in descriptor
// (e.g. `{ map, normalMap, color, emissive, emissiveIntensity, roughness, metalness, alphaTest, side, vertexColors, fromAbove }`).
import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, uv, uniform, texture, textureLoad, ivec2,
  screenUV, pass, mix, step, smoothstep, abs, getViewPosition, convertToTexture,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { POST, displayOf } from './post.js';
import { defaultContext } from './context.js';

export const TRACE = {
  bounces: 6,
  samples: 512,
  sky: [1024, 512],
  random: 'sobol', // 'sobol' | 'blue-dither'
  transmissiveBackground: 'environment', // 'environment' | 'overlay'
  denoise: false,
  wipe: 0, // 0 = 100% path-traced; 0..1 = left raster, right path-traced
};

const DEFAULT_SKIP = new Set(['sky', 'occlusion-proxy', 'shadow-proxy', 'dust', 'contact-shadows']);

/** Renders the procedural `sky.skyColour` dome into an equirectangular float DataTexture for path tracing. */
export async function renderSkyEquirect(renderer, sky, [w, h] = TRACE.sky) {
  const target = new THREE.RenderTarget(w, h, { type: THREE.FloatType, depthBuffer: false });
  const material = new THREE.MeshBasicNodeMaterial({ fog: false });
  const dir = Fn(() => {
    const phi = uv().x.sub(0.5).mul(Math.PI * 2);
    const lat = uv().y.sub(0.5).mul(Math.PI);
    return vec3(lat.cos().mul(phi.cos()), lat.sin(), lat.cos().mul(phi.sin()));
  })();
  material.colorNode = vec4(sky.skyColour(dir), 1);
  const quad = new THREE.QuadMesh(material);
  const tone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(target);
  quad.render(renderer);
  renderer.setRenderTarget(null);
  renderer.toneMapping = tone;

  const data = new Float32Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h));
  target.dispose();
  material.dispose();

  const rowMean = (y) => {
    let s = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      s += data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722;
    }
    return s / w;
  };
  const top = sky.uniforms.top.value;
  const topLum = top.r * 0.2126 + top.g * 0.7152 + top.b * 0.0722;
  if (Math.abs(rowMean(0) - topLum) < Math.abs(rowMean(h - 1) - topLum)) {
    const row = new Float32Array(w * 4);
    for (let y = 0; y < h / 2; y++) {
      const a = y * w * 4, b = (h - 1 - y) * w * 4;
      row.set(data.subarray(a, a + w * 4));
      data.copyWithin(a, b, b + w * 4);
      data.set(row, b);
    }
  }

  const map = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  map.mapping = THREE.EquirectangularReflectionMapping;
  map.colorSpace = THREE.LinearSRGBColorSpace;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.wrapS = THREE.RepeatWrapping;
  map.needsUpdate = true;
  return map;
}

/** Captures a ground/terrain node material's `colorNode` from straight above into a texture. */
function captureFromAbove(renderer, mesh, centre, span, size) {
  const scene = new THREE.Scene();
  const material = new THREE.MeshBasicNodeMaterial({ fog: false, side: THREE.DoubleSide });
  material.colorNode = mesh.material.colorNode;
  const copy = new THREE.Mesh(mesh.geometry, material);
  mesh.updateWorldMatrix(true, false);
  copy.matrixAutoUpdate = false;
  copy.matrix.copy(mesh.matrixWorld);
  scene.add(copy);
  const camera = new THREE.OrthographicCamera(-span / 2, span / 2, span / 2, -span / 2, 1, 4000);
  camera.position.set(centre[0], 2000, centre[1]);
  camera.up.set(0, 0, -1);
  camera.lookAt(centre[0], 0, centre[1]);
  camera.updateMatrixWorld();
  const target = new THREE.RenderTarget(size, size, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const tone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.toneMapping = tone;
  material.dispose();
  target.texture.colorSpace = THREE.LinearSRGBColorSpace;
  return { texture: target.texture, target };
}

function plainGeometry(geometry, matrix, { uvOf = null, colours = false } = {}) {
  const out = new THREE.BufferGeometry();
  const copy = (a, size) => {
    const data = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) data[i * size + k] = a.getComponent(i, k);
    return new THREE.BufferAttribute(data, size);
  };
  const p = geometry.attributes.position;
  out.setAttribute('position', copy(p, 3));
  if (geometry.attributes.normal) out.setAttribute('normal', copy(geometry.attributes.normal, 3));
  if (geometry.attributes.uv) out.setAttribute('uv', copy(geometry.attributes.uv, 2));
  else out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2));
  if (colours && geometry.attributes.color) out.setAttribute('color', copy(geometry.attributes.color, 3));
  if (geometry.index) out.setIndex(new THREE.BufferAttribute(Uint32Array.from(geometry.index.array), 1));
  if (matrix) out.applyMatrix4(matrix);
  if (!out.attributes.normal) out.computeVertexNormals();
  if (uvOf) {
    const q = out.attributes.position, t = out.attributes.uv;
    for (let i = 0; i < q.count; i++) {
      const [u, v] = uvOf(q.getX(i), q.getZ(i));
      t.setXY(i, u, v);
    }
  }
  return out;
}

function posedGeometry(mesh) {
  const g = mesh.geometry, n = g.attributes.position.count, at = new Float32Array(n * 3), v = new THREE.Vector3();
  mesh.updateWorldMatrix(true, false);
  if (mesh.skeleton) mesh.skeleton.update();
  for (let i = 0; i < n; i++) {
    mesh.getVertexPosition(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    at[i * 3] = v.x; at[i * 3 + 1] = v.y; at[i * 3 + 2] = v.z;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(at, 3));
  if (g.attributes.uv) out.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from({ length: n * 2 }, (_, k) => g.attributes.uv.getComponent(k >> 1, k & 1)), 2));
  if (g.index) out.setIndex(new THREE.BufferAttribute(Uint32Array.from(g.index.array), 1));
  out.computeVertexNormals();
  return out;
}

/**
 * Builds a WebGPU path-traced reference matching `live` scene, `sky`, `camera`, and post `displayOf()`.
 * Supports:
 * - Split-screen comparison wipe (`wipe` `0..1`: left = real-time raster, right = path-traced)
 * - Live toggleable spatial `DenoiseNode` filter (`denoise: true/false`)
 * - `RANDOM_SOBOL` / `RANDOM_BLUE_DITHER` sampling & `TRANSMISSIVE_BACKGROUND_ENVIRONMENT`
 * - Physical glass/transmission stand-ins
 *
 * Requires optional peer dependency `three-gpu-pathtracer`.
 */
export async function createPathTraced({
  renderer,
  scene: live,
  camera,
  sky,
  post = null,
  say = () => {},
  samples = TRACE.samples,
  bounces = TRACE.bounces,
  random = TRACE.random,
  transmissiveBackground = TRACE.transmissiveBackground,
  enableDenoise = TRACE.denoise,
  wipe: initialWipe = TRACE.wipe,
  skip = DEFAULT_SKIP,
  postConfig = POST,
  context: ctx = defaultContext,
} = {}) {
  const ptMod = await import('three-gpu-pathtracer/webgpu');
  const {
    WebGPUPathTracer,
    RANDOM_SOBOL,
    RANDOM_BLUE_DITHER,
    TRANSMISSIVE_BACKGROUND_ENVIRONMENT,
    TRANSMISSIVE_BACKGROUND_OVERLAY,
  } = ptMod;

  const t0 = performance.now();
  const scene = new THREE.Scene();
  const cache = new Map();
  const disposables = [];
  const fallbacks = new Map();
  const note = (rule, name, lost = '') => {
    const key = `${rule}: ${name}`;
    if (!fallbacks.has(key)) fallbacks.set(key, { rule, name, lost, meshes: 0 });
    fallbacks.get(key).meshes++;
  };

  say('Path tracer: capturing sky…');
  const env = await renderSkyEquirect(renderer, sky);
  disposables.push(env);
  scene.background = env;
  scene.environment = env;

  const sun = new THREE.DirectionalLight(sky.sun.color.clone(), sky.sun.intensity);
  sun.position.copy(sky.sunDir).multiplyScalar(300);
  scene.add(sun, sun.target);

  function standIn(mesh) {
    const m = mesh.material;
    const name = (m && m.name) || mesh.name || (mesh.parent && mesh.parent.name) || '';
    if (skip.has(name) || skip.has(mesh.name) || (mesh.parent && skip.has(mesh.parent.name))) {
      note('skipped', name || mesh.name);
      return null;
    }
    if (m.userData && m.userData.trace === false) {
      note('skipped', name || mesh.name, 'userData.trace = false');
      return null;
    }
    if (m.userData && m.userData.trace) {
      const t = m.userData.trace;
      if (t.fromAbove && m.colorNode) {
        const span = t.fromAbove.span || 80;
        const size = t.fromAbove.size || 1024;
        const centre = t.fromAbove.centre || [0, 0];
        const cap = captureFromAbove(renderer, mesh, centre, span, size);
        disposables.push(cap.target);
        const std = new THREE.MeshStandardMaterial({
          name,
          map: cap.texture,
          roughness: t.roughness ?? 0.9,
          metalness: t.metalness ?? 0,
          side: t.side ?? m.side,
        });
        disposables.push(std);
        note('captured from above', name, t.lost || '');
        return { material: std, uvOf: (x, z) => [(x - centre[0]) / span + 0.5, (z - centre[1]) / span + 0.5] };
      }
      const k = `trace:${m.uuid}`;
      if (!cache.has(k)) {
        const { lost, vertexColors, fromAbove: _ignored, ...params } = t;
        const isPhys = params.transmission > 0 || params.ior || params.clearcoat;
        const Ctor = isPhys ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
        const std = new Ctor({
          metalness: 0,
          roughness: 0.85,
          side: m.side,
          ...params,
          vertexColors: !!vertexColors,
          name,
        });
        disposables.push(std);
        cache.set(k, std);
      }
      note('userData.trace', name, t.lost || '');
      return { material: cache.get(k), colours: !!t.vertexColors };
    }
    const k = `std:${m.uuid}`;
    if (!cache.has(k)) {
      if (m.isMeshPhysicalNodeMaterial && m.transmission > 0) {
        const phys = new THREE.MeshPhysicalMaterial({
          name,
          color: m.color,
          roughness: m.roughness ?? 0.05,
          metalness: m.metalness ?? 0,
          transmission: m.transmission,
          ior: m.ior ?? 1.5,
          thickness: m.thickness ?? 0.8,
          attenuationColor: m.attenuationColor ? m.attenuationColor.clone() : new THREE.Color('#ffffff'),
          attenuationDistance: m.attenuationDistance ?? 4,
          side: m.side,
        });
        disposables.push(phys);
        cache.set(k, { material: phys, rule: 'physical glass' });
      } else if (m.map) {
        const std = new THREE.MeshStandardMaterial({
          name,
          map: m.map,
          normalMap: m.normalMap || null,
          roughnessMap: m.roughnessMap || null,
          metalnessMap: m.metalnessMap || null,
          roughness: m.roughness ?? 0.85,
          metalness: m.metalness ?? 0,
          alphaTest: m.alphaTest || 0,
          side: m.side,
          color: m.color,
        });
        disposables.push(std);
        cache.set(k, { material: std, rule: 'material textures' });
      } else if (m.isMeshStandardMaterial || m.isMeshStandardNodeMaterial || m.isMeshPhysicalNodeMaterial) {
        const std = new THREE.MeshStandardMaterial({
          name,
          color: m.color,
          roughness: m.roughness ?? 0.8,
          metalness: m.metalness ?? 0,
          side: m.side,
          emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0),
          emissiveIntensity: m.emissiveIntensity ?? 0,
        });
        disposables.push(std);
        cache.set(k, { material: std, rule: 'plain PBR' });
      } else {
        cache.set(k, null);
        note('skipped', name || mesh.name, `unsupported ${m.type}`);
        return null;
      }
    }
    const entry = cache.get(k);
    if (!entry) return null;
    note(entry.rule, name);
    return { material: entry.material };
  }

  say('Path tracer: converting scene…');
  const geometries = new Map();
  const visible = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
  let meshes = 0, instances = 0;

  live.updateMatrixWorld(true);
  live.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || o.isSprite || !o.material || Array.isArray(o.material) || !visible(o)) return;
    if (o.isInstancedMesh && o.count === 0) return;
    const isTransmissive = o.material.transmission > 0;
    if (o.material.colorWrite === false || (o.material.transparent && !o.material.alphaTest && !isTransmissive && !(o.material.userData && o.material.userData.trace))) return;
    const s = standIn(o);
    if (!s) return;
    if (o.isSkinnedMesh) {
      const g = posedGeometry(o);
      disposables.push(g);
      scene.add(new THREE.Mesh(g, s.material));
      meshes++;
      return;
    }
    o.updateWorldMatrix(true, false);
    if (o.isInstancedMesh) {
      const k = `${o.geometry.uuid}:${!!s.colours}`;
      if (!geometries.has(k)) {
        const g = plainGeometry(o.geometry, null, s);
        disposables.push(g);
        geometries.set(k, g);
      }
      const copy = new THREE.InstancedMesh(geometries.get(k), s.material, o.count);
      const m = new THREE.Matrix4();
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m);
        copy.setMatrixAt(i, m.premultiply(o.matrixWorld));
      }
      scene.add(copy);
      instances += o.count;
      meshes++;
      return;
    }
    const g = plainGeometry(o.geometry, o.matrixWorld, s);
    disposables.push(g);
    scene.add(new THREE.Mesh(g, s.material));
    meshes++;
  });

  const tracer = new WebGPUPathTracer(renderer);
  tracer.maxBounces = bounces;
  tracer.maxSamples = samples;
  tracer.renderToCanvas = false;
  if (RANDOM_BLUE_DITHER && RANDOM_SOBOL) {
    tracer.random = random === 'blue-dither' ? RANDOM_BLUE_DITHER : RANDOM_SOBOL;
  }
  if (TRANSMISSIVE_BACKGROUND_ENVIRONMENT !== undefined) {
    tracer.transmissiveBackground = transmissiveBackground === 'overlay'
      ? TRANSMISSIVE_BACKGROUND_OVERLAY
      : TRANSMISSIVE_BACKGROUND_ENVIRONMENT;
  }

  const state = { samples: 0, stage: 'building', complete: false, renderTime: 0, startedAt: 0 };
  tracer.addEventListener('progress', (e) => {
    state.stage = e.stage;
    if (e.stage === 'rendering' && !state.startedAt) state.startedAt = performance.now();
    if (e.samples) state.samples = e.samples.avg ?? e.samples.min ?? state.samples;
  });
  tracer.addEventListener('complete', () => {
    state.stage = 'complete';
    state.complete = true;
    state.renderTime = performance.now() - state.startedAt;
    state.samples = tracer.maxSamples;
  });

  say(`Path tracer: building BVH (${meshes} meshes, ${instances} instances)…`);
  await new Promise((r) => setTimeout(r, 20));
  tracer.setScene(scene, camera);
  const buildTime = performance.now() - t0;

  const denoiseMix = uniform(enableDenoise ? 1 : 0);
  const wipeUniform = uniform(Math.max(0, Math.min(1, initialWipe)));

  let pipeline = null, traced = null, depthMat = null, denoiseNode = null, liveRasterNode = null;
  function makePipeline() {
    traced = texture(tracer.target);
    const linear = textureLoad(traced, ivec2(screenUV.mul(vec2(traced.size(0))))).rgb;
    let colour = vec4(linear, 1);

    // Depth pass shared by height fog and optional spatial denoiser
    const depthScene = new THREE.Scene();
    depthScene.add(...scene.children.filter((c) => c.isMesh || c.isInstancedMesh).map((c) => c.clone()));
    depthMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
    depthScene.overrideMaterial = depthMat;
    const depthPass = pass(depthScene, camera, { samples: 0 });
    const depthTex = depthPass.getTextureNode('depth');

    if (sky.fog) {
      const depth = depthTex.sample(screenUV).r;
      const projectionInverse = uniform(camera.projectionMatrixInverse);
      const world = uniform(camera.matrixWorld);
      const eye = uniform(camera.position);
      const at = world.mul(vec4(getViewPosition(screenUV, depth, projectionInverse), 1)).xyz;
      const amount = sky.fogFactor(at, eye).mul(step(depth, 0.99999));
      colour = vec4(mix(linear, sky.fogColour(at, eye), amount), 1);
    }

    const rawImage = convertToTexture(colour);
    denoiseNode = denoise(rawImage, depthTex, null, camera);
    denoiseNode.lumaPhi.value = 3.5;
    denoiseNode.depthPhi.value = 4.0;
    denoiseNode.normalPhi.value = 4.0;
    denoiseNode.radius.value = 4.0;

    const image = convertToTexture(vec4(mix(rawImage.rgb, denoiseNode.rgb, denoiseMix), 1));
    pipeline = new THREE.RenderPipeline(renderer);
    pipeline.outputColorTransform = false;
    const bloomPass = bloom(image, ctx.hourly.bloom.mul(ctx.hourly.bloomGain), postConfig.bloom.radius, postConfig.bloom.threshold);
    const gradeAmount = post ? post.gradeAmount : uniform(postConfig.grade.intensity);
    const tracedDisplay = displayOf(image.add(bloomPass), gradeAmount, { config: postConfig, context: ctx });

    // Optional live split-screen wipe comparing real-time raster (left) vs path-traced (right)
    if (post && post.scenePass) {
      liveRasterNode = displayOf(post.scenePass.getTextureNode('output'), gradeAmount, { config: postConfig, context: ctx });
      const showLeft = step(screenUV.x, wipeUniform);
      const hasWipe = step(float(0.001), wipeUniform).mul(step(wipeUniform, float(0.999)));
      const divider = float(1).sub(smoothstep(0.0012, 0.0028, abs(screenUV.x.sub(wipeUniform)))).mul(hasWipe);
      const blended = mix(tracedDisplay.rgb, liveRasterNode.rgb, showLeft);
      pipeline.outputNode = vec4(mix(blended, vec3(0.98, 0.68, 0.45), divider), 1);
    } else {
      pipeline.outputNode = tracedDisplay;
    }
  }

  /** Re-captures the live sky & sun after hour or weather changes and restarts accumulation. */
  async function syncLighting() {
    const nextEnv = await renderSkyEquirect(renderer, sky);
    const oldEnv = scene.environment;
    scene.background = nextEnv;
    scene.environment = nextEnv;
    sun.color.copy(sky.sun.color);
    sun.intensity = sky.sun.intensity;
    sun.position.copy(sky.sunDir).multiplyScalar(300);
    sun.updateMatrixWorld();
    tracer.setScene(scene, camera);
    if (oldEnv && oldEnv.dispose) oldEnv.dispose();
    state.samples = 0;
    state.complete = false;
    state.startedAt = performance.now();
  }

  return {
    tracer,
    scene,
    buildTime,
    meshes,
    instances,
    wipe: wipeUniform,
    denoiseMix,
    fallbacks: () => [...fallbacks.values()],
    setWipe(x) { wipeUniform.value = Math.max(0, Math.min(1, +x || 0)); },
    setDenoise(on) { denoiseMix.value = on ? 1 : 0; },
    setBounces(n) {
      tracer.maxBounces = Math.max(1, Math.min(16, Math.round(n)));
      state.samples = 0;
      state.complete = false;
    },
    render() {
      tracer.renderSample();
      if (!tracer.target) return;
      if (!pipeline) makePipeline();
      if (traced.value !== tracer.target) traced.value = tracer.target;
      if (denoiseNode) denoiseNode.index.value = (state.samples | 0) % 4;
      pipeline.render();
    },
    reset() {
      tracer.updateCamera();
      state.samples = 0;
      state.complete = false;
      state.startedAt = 0;
    },
    syncLighting,
    dispose() {
      if (denoiseNode && denoiseNode.dispose) denoiseNode.dispose();
      if (pipeline && pipeline.dispose) pipeline.dispose();
      if (depthMat) depthMat.dispose();
      if (tracer.dispose) tracer.dispose();
      for (const d of disposables) if (d && d.dispose) d.dispose();
    },
    get samples() { return state.samples; },
    get stage() { return state.stage; },
    get complete() { return state.complete; },
    get renderTime() { return state.renderTime || (state.startedAt ? performance.now() - state.startedAt : 0); },
  };
}
