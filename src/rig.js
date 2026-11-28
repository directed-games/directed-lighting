// Turnkey high-level facade (`createDirectedLighting`) and drop-in glTF enhancer (`prepareGLTF`)
// so any Three.js r187 WebGPU app can boot the entire directed-lighting stack in ~10 lines of code.
import * as THREE from 'three/webgpu';
import { lights } from 'three/tsl';
import { createLightingContext } from './context.js';
import { QUALITY_PRESETS, withSettings } from './quality.js';
import { upscaleSettings } from './upscale.js';
import { createStill } from './still.js';
import { createSky, createDust } from './sky.js';
import { createDaylight } from './daylight.js';
import { createWeather } from './weather.js';
import { createPost } from './post.js';
import { createReflection } from './reflect.js';
import { createWarmup } from './warmup.js';
import { createAutoExposure } from './grading.js';
import { createAutoScaler } from './autoscaler.js';
import { createAudit } from './audit.js';
import { mergeStillShadows, mergeStillDepth, createContactShadows } from './shadows.js';
import { extractEmissiveSources } from './lamps.js';
import { enableClusteredLighting } from './photometric.js';
import { serializeLook, applyLookPreset, decodeLookFromParam } from './presets.js';
import { inspectMaterials, createDebugViewController } from './diagnostics.js';
import { createGPULightMapper } from './lightmapper.js';
import { createRayTracedLighting } from './raytracing.js';
import { createWaterMaterial, createGlassMaterial } from './shaders/water.js';
import { createFoliageMaterial } from './shaders/foliage.js';

const DEFAULT_GLTF_PATTERNS = {
  glass: /glass|window|crystal|lens|bottle/i,
  water: /water|pond|pool|river|lagoon|puddle/i,
  foliage: /leaf|leaves|foliage|canopy|bush|fern|hedge|grass/i,
};

/**
 * Drop-in enhancer for any loaded `.glb`/`.gltf` scene (`gltf` object or root `Object3D`):
 * - Sets shadow flags and wires `envMap` + `lightsNode`
 * - Attaches `userData.trace` stand-in descriptors so WebGPU path tracing works cleanly
 * - Upgrades materials matching naming or `userData` hints (glass, water, foliage)
 * - Extracts emissive meshes for `createLampPoolController`
 * - Registers static opaque meshes for `mergeStillShadows` and `mergeStillDepth`
 */
export function prepareGLTF(gltfOrRoot, rig = null, {
  env = rig ? rig.env : null,
  lightsNode = null,
  registerStatic = true,
  upgradeGlass = true,
  upgradeWater = true,
  upgradeFoliage = true,
  extractEmissive = true,
  patterns = DEFAULT_GLTF_PATTERNS,
  context = rig ? rig.ctx : undefined,
} = {}) {
  const root = gltfOrRoot && gltfOrRoot.scene ? gltfOrRoot.scene : gltfOrRoot;
  if (!root || !root.traverse) {
    throw new Error('prepareGLTF: expected a GLTF result ({ scene }) or Object3D.');
  }

  const staticMeshes = [];
  const glowingMeshes = [];
  const upgradedMaterials = [];
  const lightSets = lightsNode ? { still: lightsNode, dynamic: lightsNode, far: lightsNode } : {};

  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || !o.material) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat) return;
    const matName = `${mat.name || ''} ${o.name || ''}`;
    const extras = (mat.userData && mat.userData.directedLighting) || (o.userData && o.userData.directedLighting) || null;
    const kind = (extras && extras.kind) || null;

    if (upgradeGlass && (kind === 'glass' || (patterns.glass && patterns.glass.test(matName)))) {
      const next = createGlassMaterial({
        name: mat.name || `${o.name}-glass`,
        colour: mat.color ? `#${mat.color.getHexString()}` : '#e8f5ff',
        roughness: Math.min(0.15, mat.roughness ?? 0.04),
        env,
        lightSets,
      });
      o.material = next;
      o.castShadow = false;
      o.receiveShadow = true;
      upgradedMaterials.push({ mesh: o, from: mat, to: next, kind: 'glass' });
      return;
    }

    if (upgradeWater && (kind === 'water' || (patterns.water && patterns.water.test(matName)))) {
      const next = createWaterMaterial({
        name: mat.name || `${o.name}-water`,
        env,
        lightSets,
        context,
      });
      o.material = next;
      o.castShadow = false;
      o.receiveShadow = true;
      upgradedMaterials.push({ mesh: o, from: mat, to: next, kind: 'water' });
      return;
    }

    if (upgradeFoliage && (kind === 'foliage' || (patterns.foliage && patterns.foliage.test(matName))) && mat.map) {
      const next = createFoliageMaterial({
        name: mat.name || `${o.name}-foliage`,
        map: mat.map,
        normalMap: mat.normalMap || null,
        env,
        lightSets,
        sunDir: rig && rig.sky ? rig.sky.sunDir : undefined,
        wind: rig && rig.quality ? rig.quality.wind : true,
        context,
      });
      o.material = next;
      o.castShadow = true;
      o.receiveShadow = true;
      upgradedMaterials.push({ mesh: o, from: mat, to: next, kind: 'foliage' });
      return;
    }

    // Wire standard/node materials into the kit's IBL, light sets, shadows & path-tracer stand-ins
    if (env && !mat.envMap) mat.envMap = env;
    if (lightsNode && mat.isNodeMaterial && !mat.lightsNode) mat.lightsNode = lightsNode;
    if (!mat.userData.trace) {
      mat.userData.trace = {
        ...(mat.map ? { map: mat.map } : {}),
        ...(mat.normalMap ? { normalMap: mat.normalMap } : {}),
        ...(mat.color ? { color: mat.color.clone() } : {}),
        ...(mat.emissive ? { emissive: mat.emissive.clone(), emissiveIntensity: mat.emissiveIntensity ?? 0 } : {}),
        roughness: mat.roughness ?? 0.85,
        metalness: mat.metalness ?? 0,
        alphaTest: mat.alphaTest || 0,
        side: mat.side,
      };
    }

    const isEmissive = mat.emissive && mat.emissiveIntensity > 0.5 && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.05;
    if (isEmissive) glowingMeshes.push(o);

    if (!o.isSkinnedMesh && !mat.transparent) {
      o.castShadow = true;
      o.receiveShadow = true;
      staticMeshes.push(o);
    }
  });

  const emissiveSources = extractEmissive && glowingMeshes.length
    ? extractEmissiveSources(glowingMeshes, (m) => (
      m && m.emissive && m.emissiveIntensity > 0.5
        ? { colour: m.emissive, glow: m.emissiveIntensity }
        : null
    ))
    : [];

  if (registerStatic && rig && typeof rig.registerStatic === 'function' && staticMeshes.length) {
    rig.registerStatic(staticMeshes);
  }

  return {
    root,
    staticMeshes,
    glowingMeshes,
    emissiveSources,
    upgradedMaterials,
    report: inspectMaterials(root),
  };
}

/**
 * Turnkey 10-line orchestrator for the complete directed-lighting WebGPU stack.
 *
 * ```js
 * const rig = createDirectedLighting(renderer, scene, camera, {
 *   quality: 'high',
 *   look: 'cathedral-chiaroscuro',
 * });
 * rig.prepareGLTF(gltf);
 * renderer.setAnimationLoop(() => { rig.update(clock.getDelta()); rig.render(); });
 * ```
 */
export function createDirectedLighting(renderer, scene, camera, {
  preset = 'high',
  query = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null,
  tone = null,
  hour = 14.3,
  dayMinutes = 0,
  weather: initialWeather = 'haze',
  look = null,
  clustered = false,
  enableMirror = false,
  mirrorPlane = 0,
  enableDust = true,
  enableContactShadows = true,
  enableAutoExposure = false,
  enableAutoScaler = false,
  targetFps = 60,
  volumetricScene: userVolumetricScene = null,
  skyConfig = undefined,
  postConfig = undefined,
  context: userCtx = null,
  environment = 'sky',
  worldScale = 1,
} = {}) {
  const ctx = userCtx || createLightingContext();
  const presetKey = query && QUALITY_PRESETS[query.get('quality')] ? query.get('quality') : (QUALITY_PRESETS[preset] ? preset : 'high');
  const { quality, changed } = withSettings(QUALITY_PRESETS[presetKey], query);
  const upscale = upscaleSettings(quality, query);
  const still = createStill(query);

  if (clustered) {
    const cfg = typeof clustered === 'object' ? clustered : {};
    enableClusteredLighting(renderer, cfg);
  }

  const sky = createSky(scene, renderer, skyConfig, quality, { worldScale });
  // Keep the dome inside the game's far plane (camera.far is read, never written).
  let fittedFar = null;
  const fitSky = () => {
    if (camera.far === fittedFar) return;
    fittedFar = camera.far;
    sky.setRadius(Math.min(sky.atmosphere.dome * worldScale, 0.9 * camera.far));
  };
  fitSky();
  if (environment !== 'sky' && !(environment && environment.isTexture)) {
    throw new Error(`createDirectedLighting: environment must be 'sky' or a THREE.Texture, got ${String(environment)}. Pass environment: 'sky' for the built-in PMREM sky capture, or a loaded THREE.Texture to use your own.`);
  }
  if (environment !== 'sky') sky.environment = () => environment;
  const env = sky.environment();
  const volumetricScene = userVolumetricScene || new THREE.Scene();
  const occlusionScene = new THREE.Scene();

  if (enableDust) createDust(scene, quality, sky, { context: ctx, worldScale });

  const mirror = enableMirror && quality.reflect ? createReflection({
    renderer,
    camera,
    quality: quality.reflect,
    renderScale: upscale.scale,
    plane: mirrorPlane,
    walls: occlusionScene.children,
    moving: [sky.dome],
    context: ctx,
  }) : null;

  const post = createPost(renderer, scene, camera, quality, {
    ...(tone || (query && query.get('tone')) ? { tone: tone || query.get('tone') } : {}),
    occlusion: quality.ao ? occlusionScene : null,
    volumetricScene,
    sun: sky.sun,
    sky,
    upscale,
    mirror,
    config: postConfig,
    context: ctx,
  });

  const daylight = createDaylight({
    sky,
    renderer,
    query,
    still,
    hour,
    minutes: dayMinutes,
    context: ctx,
  });
  const weather = createWeather({ sky, query, hold: initialWeather });
  const warmup = createWarmup(scene, { frames: 3 });
  const autoExposure = createAutoExposure({ enabled: enableAutoExposure });
  const autoScaler = createAutoScaler({ post, renderer, targetFps, enabled: enableAutoScaler, context: ctx });
  const contact = enableContactShadows ? createContactShadows(scene, undefined, { worldScale }) : null;
  if (contact) {
    contact.mesh.userData.trace = false;
    contact.mesh.material.userData.trace = false;
  }
  const debugViews = createDebugViewController(scene);

  const lookFromUrl = query ? decodeLookFromParam(query.get('look')) : null;
  if (lookFromUrl) {
    applyLookPreset(lookFromUrl, { daylight, weather, sky, post, context: ctx });
  } else if (look) {
    applyLookPreset(look, { daylight, weather, sky, post, context: ctx });
  }

  let raytracing = null;
  let pathtraced = null;
  let lightmapper = null;
  let lastFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
  const defaultFollow = new THREE.Vector3();

  const rig = {
    ctx,
    renderer,
    scene,
    camera,
    preset: presetKey,
    quality,
    settingsChanged: changed,
    upscale,
    still,
    sky,
    env,
    volumetricScene,
    occlusionScene,
    mirror,
    post,
    daylight,
    weather,
    warmup,
    autoExposure,
    autoScaler,
    contact,
    debugViews,
    get raytracing() { return raytracing; },
    get pathtraced() { return pathtraced; },
    get lightmapper() { return lightmapper; },

    registerStatic(meshes) {
      if (!meshes || !meshes.length) return;
      mergeStillShadows(scene, meshes, sky.sun);
      if (quality.ao || quality.reflect) mergeStillDepth(occlusionScene, meshes);
      if (raytracing) raytracing.rebuild(scene);
    },

    prepareGLTF(gltfOrRoot, opts = {}) {
      return prepareGLTF(gltfOrRoot, rig, {
        lightsNode: lights([sky.sun]),
        ...opts,
      });
    },

    applyLook(presetOrId) {
      return applyLookPreset(presetOrId, { daylight, weather, sky, post, context: ctx });
    },

    exportLook(name = 'Custom Look') {
      return serializeLook({ name, daylight, weather, sky, post, context: ctx });
    },

    setDebugView(mode) {
      return debugViews.setMode(mode);
    },

    inspectMaterials(opts) {
      return inspectMaterials(scene, opts);
    },

    /** Builds & attaches real-time GPU BVH ray-traced sun shadows and RTAO to `scenePass`. */
    async enableRayTracing(opts = {}) {
      if (raytracing) { raytracing.dispose(); raytracing = null; }
      raytracing = await createRayTracedLighting(scene, opts);
      post.scenePass.contextNode = raytracing.createContextNode({
        sun: sky.sun,
        baseContext: post.scenePass.contextNode || null,
      });
      return raytracing;
    },

    /** Toggles WebGPU path-traced reference mode (with optional split-screen wipe & denoiser). */
    async enablePathTracing(on = true, opts = {}) {
      if (!on) {
        if (pathtraced) { pathtraced.dispose(); pathtraced = null; }
        return null;
      }
      if (pathtraced) return pathtraced;
      const { createPathTraced } = await import('./pathtraced.js');
      pathtraced = await createPathTraced({ renderer, scene, camera, sky, post, context: ctx, ...opts });
      return pathtraced;
    },

    /** Creates or re-runs an in-engine WebGPU VXGI GPU LightMapper bake. */
    async bakeLightmap(opts = {}) {
      if (lightmapper) lightmapper.dispose();
      lightmapper = createGPULightMapper({ renderer, scene, ...opts });
      lightmapper.bake(opts.samples ?? 24, { applyImmediately: opts.apply !== false });
      return lightmapper;
    },

    update(dt = 1 / 60, { target = defaultFollow } = {}) {
      const now = typeof performance !== 'undefined' ? performance.now() : lastFrameMs + dt * 1000;
      const frameMs = now - lastFrameMs;
      lastFrameMs = now;

      const stepDt = still || pathtraced ? 0 : Math.min(dt, 0.1);
      if (!pathtraced) {
        daylight.update(stepDt);
        weather.update(daylight.hour);
        autoScaler.sample(frameMs, now);
      }
      fitSky();
      sky.follow(target);
      if (raytracing) raytracing.update(sky.sunDir);
      if (autoExposure.enabled && !pathtraced) {
        const estLuma = 0.2 + sky.uniforms.air.value * 0.45;
        const gain = autoExposure.update(stepDt, { estimatedLuminance: estLuma });
        if (daylight.setAdaptation) daylight.setAdaptation(gain);
        else renderer.toneMappingExposure = renderer.toneMappingExposure * gain;
      } else if (daylight.setAdaptation && daylight.adaptation !== 1) {
        daylight.setAdaptation(1);
      }
      if (contact) contact.commit();
    },

    render() {
      if (pathtraced) {
        pathtraced.render();
      } else {
        post.render();
        warmup.step();
      }
    },

    audit() {
      const base = createAudit({
        renderer, scene, camera, quality, name: presetKey, settingsChanged: changed,
        upscale, post, daylight, weather, sky, backend: 'webgpu', context: ctx,
      });
      return {
        ...base(),
        samplers: inspectMaterials(scene),
        autoScaler: autoScaler.stats(),
        debugView: debugViews.mode,
        raytracing: !!raytracing,
        pathtraced: pathtraced ? { stage: pathtraced.stage, samples: pathtraced.samples } : null,
      };
    },

    dispose() {
      if (pathtraced) { pathtraced.dispose(); pathtraced = null; }
      if (raytracing) { raytracing.dispose(); raytracing = null; }
      if (lightmapper) { lightmapper.dispose(); lightmapper = null; }
      debugViews.dispose();
      post.dispose();
      if (mirror && mirror.dispose) mirror.dispose();
    },
  };

  return rig;
}
