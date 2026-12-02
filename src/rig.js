// Turnkey high-level facade (`createDirectedLighting`) and drop-in glTF enhancer (`prepareGLTF`)
// so any Three.js r187 WebGPU app can boot the entire directed-lighting stack in ~10 lines of code.
import * as THREE from 'three/webgpu';
import { uniform, mix, renderOutput } from 'three/tsl';
import { createLightingContext } from './context.js';
import { createLedger } from './ledger.js';
import { QUALITY_PRESETS, withSettings } from './quality.js';
import { upscaleSettings } from './upscale.js';
import { createStill } from './still.js';
import { createSky, createDust } from './sky.js';
import { setWind as setContextWind } from './wind.js';
import { createDaylight } from './daylight.js';
import { createWeather } from './weather.js';
import { createPost, createPostNode, createPostGrade, applyTone } from './post.js';
import { createReflection } from './reflect.js';
import { createWarmup, prewarmPipelines } from './warmup.js';
import { createAutoExposure } from './grading.js';
import { createLightingVolumes } from './environment.js';
import { createProbeGrid, createProbeManager, createReflectionProbe, createReflectionProbeManager } from './probes.js';
import { createLightingBudget } from './budget.js';
import { createFroxelVolumetricFog } from './volumetrics.js';
import { createAutoScaler } from './autoscaler.js';
import { createAudit } from './audit.js';
import { createContactShadows, steadyShadow } from './shadows.js';
import { createLevels } from './levels.js';
import { extractEmissiveSources } from './lamps.js';
import { createLightAdopter, adoptMaterials, detectMaterials, DEFAULT_GLTF_PATTERNS } from './adopt.js';
import { enableClusteredLighting } from './photometric.js';
import { serializeLook, applyLookPreset, decodeLookFromParam } from './presets.js';
import { inspectMaterials, createDebugViewController } from './diagnostics.js';
import { runChecks } from './check.js';
import { createGPULightMapper } from './lightmapper.js';
import { createRayTracedLighting } from './raytracing.js';

const SUN_MODES = ['drive', 'add', 'none'];
const POST_MODES = ['kit', 'node', 'none'];

/** True when `light` gives light: positive intensity and it and every ancestor visible. */
function isLit(light) {
  if (!(light.intensity > 0)) return false;
  for (let o = light; o; o = o.parent) if (!o.visible) return false;
  return true;
}

// What `overhaul` fills in for options the caller did not pass.
const OVERHAUL_DEFAULTS = { sun: 'drive', post: 'kit' };

const label = (o) => `${(o && o.type) || typeof o} "${(o && (o.name || o.uuid)) || String(o)}"`;

/** True when `object` is `ancestor` or sits under it. */
function isUnder(object, ancestor) {
  for (let o = object; o; o = o.parent) if (o === ancestor) return true;
  return false;
}

/** True when a mesh has at least one material slot that is not transparent. */
function isOpaque(mesh) {
  const slots = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return slots.some((m) => m && !m.transparent);
}

/** True when every opaque mesh under `object` belongs to a rig: a skinned mesh, or a mesh riding a bone. */
function holdsOnlyRig(object) {
  let ok = true;
  object.traverse((o) => {
    if (!ok || !o.isMesh || o.isSkinnedMesh || !isOpaque(o)) return;
    for (let p = o.parent; p && p !== object.parent; p = p.parent) if (p.isBone) return;
    ok = false;
  });
  return ok;
}

/**
 * The actor a skinned mesh moves as: the lowest ancestor below `root` that holds both the mesh and its
 * skeleton's bones (the glTF armature node), as long as that ancestor holds nothing static (no opaque mesh
 * that is neither skinned nor riding a bone); else the mesh itself. Higher ancestors hold everything the
 * lowest one does, so the climb never passes a node with static meshes.
 */
function skinnedActor(mesh, root) {
  const bone = mesh.skeleton && mesh.skeleton.bones.find(Boolean);
  if (bone && mesh !== root) {
    for (let a = mesh.parent; a && a !== root; a = a.parent) {
      if (isUnder(bone, a)) return holdsOnlyRig(a) ? a : mesh;
    }
  }
  return mesh;
}

/** The child of `root` that `object` sits under (`object` itself when it is a child), or null at `root`. */
function topChild(object, root) {
  let o = object;
  while (o && o.parent !== root) o = o.parent;
  return o || null;
}

/** Validates the `overhaul` option and returns `{ actors, animations }`, or null when it is off. */
function readOverhaul(option) {
  if (option === undefined || option === false || option === null) return null;
  const fix = 'Fix: pass overhaul: true, or overhaul: { actors: [object, ...], animations: gltf.animations }.';
  if (option !== true && (typeof option !== 'object' || Array.isArray(option))) {
    throw new Error(`createDirectedLighting: overhaul must be true, false or { actors, animations }, got ${String(option)}. Cause: overhaul takes the whole scene over in one call and needs no other value. ${fix}`);
  }
  const { actors = [], animations = [] } = option === true ? {} : option;
  if (!Array.isArray(actors)) {
    throw new Error(`createDirectedLighting: overhaul.actors must be an array of Object3Ds, got ${typeof actors}. Cause: a single object or a loader result was passed instead of a list. ${fix}`);
  }
  const bad = actors.findIndex((a) => !a || !a.isObject3D);
  if (bad !== -1) {
    const got = actors[bad] === null ? 'null' : typeof actors[bad];
    throw new Error(`createDirectedLighting: overhaul.actors[${bad}] must be an Object3D, got ${got}${actors[bad] && actors[bad].scene ? ' (a glTF result)' : ''}. Cause: the entry is missing, not loaded yet, or not a three.js object. ${fix}`);
  }
  if (!Array.isArray(animations) || animations.some((c) => !c || !Array.isArray(c.tracks))) {
    throw new Error(`createDirectedLighting: overhaul.animations must be an array of AnimationClips, got ${String(animations)}. Cause: an entry is not a clip (pass gltf.animations, not the gltf). ${fix}`);
  }
  return { actors: [...actors], animations: [...animations] };
}

/** Of the lit lights, the brightest shadow-casting one, else the brightest overall, else null. */
function pickSun(all) {
  const lights = all.filter(isLit);
  const casters = lights.filter((l) => l.castShadow);
  const pool = casters.length ? casters : lights;
  return pool.reduce((best, l) => (!best || l.intensity > best.intensity ? l : best), null);
}

/**
 * Drop-in enhancer for any loaded `.glb`/`.gltf` scene (`gltf` object or root `Object3D`):
 * - Sets shadow flags; without a rig, wires `env` into `envMap` (with a rig the sky arrives through
 *   `scene.environment`). Never sets `lightsNode`, so the game's own lights stay visible.
 * - Attaches `userData.trace` stand-in descriptors so WebGPU path tracing works cleanly
 * - Detects glass, water and foliage material slots (naming or `userData` hints) and lists them in `detected`.
 *   With a rig nothing is swapped: hand them over with `rig.adoptMaterials`. Without a rig they are upgraded
 *   here (`adoptMaterials` with direct writes) and listed in `upgradedMaterials`.
 * - Extracts emissive meshes for `createLampPoolController`
 * - Lists opaque meshes in `staticMeshes` (never merges them; pass static roots to `rig.addLevel` yourself)
 *
 * `lightsNode` only feeds the light sets of glass/water/foliage materials upgraded without a rig.
 * With a rig, writes to the game's meshes and materials go through `rig.ledger`.
 */
export function prepareGLTF(gltfOrRoot, rig = null, {
  env = rig ? rig.env : null,
  lightsNode = null,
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
  const ledger = rig && rig.ledger;
  const write = (target, key, value) => {
    if (target[key] === value) return;
    if (ledger) {
      ledger.set(target, key, value);
      if (rig && !rig.enabled) target[key] = ledger.original(target, key);
    } else target[key] = value;
  };

  root.updateMatrixWorld(true);
  const kinds = [upgradeGlass && 'glass', upgradeWater && 'water', upgradeFoliage && 'foliage'].filter(Boolean);
  const detected = detectMaterials(root, { patterns, kinds });
  // With a rig the game hands materials over with rig.adoptMaterials; without one they upgrade here.
  if (!rig) {
    upgradedMaterials.push(...adoptMaterials(root, { env, lightSets, context, patterns, kinds }).upgraded);
  }
  // A mesh whose first slot became a kit material keeps the kit's own shadow flags and trace.
  const upgradedFirst = new Set(upgradedMaterials.filter((u) => u.slot === 0).map((u) => u.mesh));
  root.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || !o.material || upgradedFirst.has(o)) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat) return;

    // Wire standard/node materials into the kit's IBL, shadows & path-tracer stand-ins. With a rig the
    // sky arrives through scene.environment; a per-material envMap would override a game's own environment.
    if (!rig && env && !mat.envMap) write(mat, 'envMap', env);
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
      write(o, 'castShadow', true);
      write(o, 'receiveShadow', true);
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

  return {
    root,
    staticMeshes,
    glowingMeshes,
    emissiveSources,
    upgradedMaterials,
    detected,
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
 * const timer = new THREE.Timer();
 * renderer.setAnimationLoop(() => { timer.update(); rig.update(timer.getDelta()); rig.render(); });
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
  lightingBudgetMs = null,
  enableProfiler = false,
  probes: probesOption = null,
  probesPerFrame = 24,
  reflectionProbes: reflectionProbesOption = null,
  volumetricScene: userVolumetricScene = null,
  froxelFog: froxelOption = false,
  volumes: volumesOption = null,
  skyModel = 'stylized',
  sunModel = 'keys',
  physicalSun = null,
  contactDepth = 'auto',
  shadowFilter = 'auto',
  skyConfig = undefined,
  postConfig = undefined,
  context: userCtx = null,
  environment = 'sky',
  worldScale = 1,
  autoShadows = true,
  sun: sunOption,
  fillScale = 0.35,
  post: postOption,
  pools: poolOptions = {},
  overhaul: overhaulOption = false,
  debug = false,
} = {}) {
  const overhaulConfig = readOverhaul(overhaulOption);
  // Explicit options win; overhaul only fills in what the caller left out. Its defaults match the plain
  // ones today; they are kept apart so overhaul stays "the kit owns sun and frame" if the plain ones change.
  const defaults = overhaulConfig ? OVERHAUL_DEFAULTS : { sun: 'drive', post: 'kit' };
  const sunMode = sunOption !== undefined ? sunOption : defaults.sun;
  const postMode = postOption !== undefined ? postOption : defaults.post;
  if (!POST_MODES.includes(postMode)) {
    throw new Error(`createDirectedLighting: post must be 'kit', 'node' or 'none', got ${String(postMode)}. Pass post: 'kit' to let the kit render the frame, 'node' to get rig.outputNode(colour) for your own RenderPipeline, or 'none' for lighting only with your own renderer.render().`);
  }
  const kitPost = postMode === 'kit';
  const ctx = userCtx || createLightingContext();
  const ledger = createLedger();
  // Everything already in the scene belongs to the game; whatever appears during construction is the kit's.
  const gameObjects = new Set();
  scene.traverse((o) => gameObjects.add(o));
  const owned = new Set();
  const gameEnvironment = scene.environment;
  const gameFog = scene.fogNode;
  const respected = { environment: false, fog: false };
  const presetKey = query && QUALITY_PRESETS[query.get('quality')] ? query.get('quality') : (QUALITY_PRESETS[preset] ? preset : 'high');
  const { quality, changed } = withSettings(QUALITY_PRESETS[presetKey], query);
  const upscale = upscaleSettings(quality, query);
  const still = createStill(query);

  if (clustered) {
    const cfg = typeof clustered === 'object' ? clustered : {};
    enableClusteredLighting(renderer, cfg);
  }

  if (!SUN_MODES.includes(sunMode)) {
    throw new Error(`createDirectedLighting: sun must be 'drive', 'add' or 'none', got ${String(sunMode)}. Pass sun: 'drive' to light the game's own DirectionalLight, 'add' to add the kit's sun beside it, or 'none' for no sun.`);
  }
  const gameSuns = [];
  scene.traverse((o) => { if (o.isDirectionalLight) gameSuns.push(o); });
  const driven = sunMode === 'drive' ? pickSun(gameSuns) : null;
  // Its target may join the scene during createSky; it is still the game's.
  if (driven) gameObjects.add(driven.target);
  let sunSource = driven ? 'game' : (sunMode === 'none' ? 'none' : 'kit');
  const otherSuns = gameSuns.filter((l) => l !== driven);
  // The kit's sky environment already fills the shadows; the game's flat fill would double it.
  // A game that keeps its own scene.environment gets no kit fill, so its lights stay as they are.
  // Runs at creation and on every shadow scan; the ledger guard dims each fill once.
  const dimFills = () => {
    if (sunMode !== 'drive' || gameEnvironment) return;
    scene.traverse((o) => {
      if (!(o.isAmbientLight || o.isHemisphereLight) || owned.has(o) || ledger.has(o, 'intensity')) return;
      ledger.set(o, 'intensity', o.intensity * fillScale);
    });
  };
  dimFills();

  const sky = createSky(scene, renderer, skyConfig, quality, {
    worldScale,
    sun: sunMode === 'none' ? false : driven,
    ledger,
    model: skyModel,
    context: ctx,
  });
  const applySunShadowFilter = (light) => {
    if (!light || shadowFilter === 'pcf' || shadowFilter === false) return;
    const isTemporal = quality.aa === 'traa' || quality.aa === 'taau';
    if (shadowFilter === 'auto' && isTemporal) return;
    steadyShadow(light, shadowFilter === 'tent-3' ? 3 : 5);
  };
  applySunShadowFilter(sky.sun);
  // createSky writes scene.fogNode directly; put the game's value back and re-apply ours through the ledger.
  // A classic scene.fog counts as the game's fog too: a non-null fogNode would render in its place.
  const kitFog = scene.fogNode;
  scene.fogNode = gameFog;
  if (gameFog || scene.fog) respected.fog = true;
  else if (kitFog) ledger.set(scene, 'fogNode', kitFog);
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
  if (gameEnvironment) respected.environment = true;
  else ledger.set(scene, 'environment', env);
  const volumetricScene = userVolumetricScene || new THREE.Scene();
  const occlusionScene = new THREE.Scene();

  const dust = enableDust ? createDust(scene, quality, sky, { context: ctx, worldScale }) : null;

  // The mirror composites inside the kit's post, so only post: 'kit' builds it.
  const mirror = kitPost && enableMirror && quality.reflect ? createReflection({
    renderer,
    camera,
    quality: quality.reflect,
    renderScale: upscale.scale,
    plane: mirrorPlane,
    walls: occlusionScene.children,
    moving: [sky.dome],
    context: ctx,
  }) : null;

  const froxel = kitPost && froxelOption
    ? createFroxelVolumetricFog(renderer, typeof froxelOption === 'object' ? froxelOption : {})
    : null;
  const volumeManager = volumesOption && typeof volumesOption.sample === 'function'
    ? volumesOption
    : createLightingVolumes({ zones: Array.isArray(volumesOption) ? volumesOption : [] });
  const volumeStack = {};

  const meterOpt = enableAutoExposure
    ? (typeof enableAutoExposure === 'object' ? { enabled: true, ...enableAutoExposure } : { enabled: true })
    : null;
  const toneName = tone || (query && query.get('tone')) || undefined;
  // post: 'kit' renders the frame; rebuilt with the same options when the sun changes.
  const buildPost = () => createPost(renderer, scene, camera, quality, {
    ...(toneName ? { tone: toneName } : {}),
    occlusion: (quality.ao || (quality.contact && contactDepth !== 'scene')) ? occlusionScene : null,
    contactDepth,
    volumetricScene,
    froxelFog: froxel,
    exposureMeter: meterOpt,
    sun: sunSource === 'none' ? null : sky.sun,
    sky,
    upscale,
    mirror,
    config: postConfig,
    ledger,
    context: ctx,
  });
  let post = kitPost ? buildPost() : null;
  // post: 'node' tone maps in its output node, so it owns the renderer's tone mapping too.
  if (postMode === 'node') applyTone(renderer, toneName, postConfig, ledger);
  // Shared by every rig.outputNode() graph and by looks, so grade changes reach all of them.
  const nodeGrade = postMode === 'node' ? createPostGrade(postConfig) : null;
  const postNodes = [];
  // Kit materials created by rig.adoptMaterials (disposed when a mesh leaves the scene or on rig.dispose()).
  const adoptedMaterials = new Set();
  // 1 while the rig is enabled, 0 while setEnabled(false): every outputNode() graph mixes on it.
  const enabledFactor = postMode === 'node' ? uniform(1).setName('directedLightingEnabled') : null;
  // The post looks read and write: the kit's post, or the node graphs' shared grade uniforms.
  // audit() takes the kit's post only, since it also reads sharpness, which node graphs lack.
  const lookPost = () => post || nodeGrade;

  // post: 'none' leaves the renderer's exposure alone: daylight exposes a private target, and
  // update() scales the sun and sky by private / renderer exposure instead.
  const privateExposure = postMode === 'none' ? { toneMappingExposure: 1 } : null;
  const daylight = createDaylight({
    sky,
    renderer,
    query,
    still,
    hour,
    minutes: dayMinutes,
    sunModel,
    physicalSun,
    context: ctx,
    ...(privateExposure ? { exposureTarget: privateExposure } : {}),
  });
  const matchExposure = () => {
    if (!privateExposure) return;
    const game = renderer.toneMappingExposure;
    // A game exposure of 0 (or unset) renders black whatever the kit does; keep the last scale.
    if (!(game > 0)) return;
    sky.setExposureScale(privateExposure.toneMappingExposure / game);
  };
  matchExposure();
  const weather = createWeather({ sky, query, hold: initialWeather });
  const warmup = createWarmup(scene, { frames: 3 });
  const cpuAutoExposure = createAutoExposure({ enabled: !!enableAutoExposure });
  // Prefer GPU pre-tonemap scene exposure metering when post: 'kit' runs on WebGPU compute;
  // fall back to scalar adaptation when running without GPU compute or outside post: 'kit'.
  const getActiveAutoExposure = () => (post && post.exposureMeter && post.exposureMeter.supported ? post.exposureMeter : cpuAutoExposure);
  // Reads rig's current post, which a late sun switch replaces. Outside post: 'kit' there is no scene
  // pass to scale and the renderer's mip bias is the game's, so the scaler only measures.
  const scaledPost = kitPost ? {
    get scenePass() { return post.scenePass; },
    get upscale() { return post.upscale; },
  } : null;
  const autoScaler = createAutoScaler({ post: scaledPost, renderer: kitPost ? renderer : null, targetFps, enabled: enableAutoScaler, context: ctx, ledger });
  const wantBudget = lightingBudgetMs != null || !!enableProfiler;
  const budget = wantBudget ? createLightingBudget({
    post: () => post,
    renderer,
    budgetMs: typeof lightingBudgetMs === 'number' ? lightingBudgetMs : 8.0,
    enabled: lightingBudgetMs != null,
    context: ctx,
    ledger,
  }) : null;
  const reflectionProbeMgr = createReflectionProbeManager();
  if (Array.isArray(reflectionProbesOption)) {
    for (const p of reflectionProbesOption) {
      if (!p) continue;
      reflectionProbeMgr.add(typeof p.capture === 'function' ? p : createReflectionProbe({ pmrem: true, ...p }));
    }
  }
  const probeManager = createProbeManager({
    grids: [],
    renderer,
    scene,
    sky,
    getHidden: () => [...levels.actors],
    context: ctx,
  });
  let currentEnvTex = env;
  const contact = enableContactShadows ? createContactShadows(scene, undefined, { worldScale }) : null;
  if (contact) {
    contact.mesh.userData.trace = false;
    contact.mesh.material.userData.trace = false;
  }
  const debugViews = createDebugViewController(scene);

  const lookFromUrl = query ? decodeLookFromParam(query.get('look')) : null;
  if (lookFromUrl) {
    applyLookPreset(lookFromUrl, { daylight, weather, sky, post: lookPost(), context: ctx });
  } else if (look) {
    applyLookPreset(look, { daylight, weather, sky, post: lookPost(), context: ctx });
  }

  let raytracing = null;
  let pathtraced = null;
  let lightmapper = null;
  let lastFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
  // The camera's world position each update: the dome is centred on it, and by default the sun shadow too.
  const eye = new THREE.Vector3();
  // How often each entry point ran since creation (overhaul's own take-over calls count too); read by check().
  const calls = { update: 0, render: 0, adoptLights: 0, adoptMaterials: 0, addLevel: 0, addActor: 0 };

  // Marks objects the kit added (and their descendants) so coexist passes such as autoShadows skip them.
  const own = (object) => { object.traverse((o) => owned.add(o)); };
  // Runs `fn` and marks every object it added to the scene as kit-owned.
  const adopt = (fn) => {
    const before = new Set();
    scene.traverse((o) => before.add(o));
    const result = fn();
    scene.traverse((o) => { if (!before.has(o)) owned.add(o); });
    return result;
  };
  // Fixed point and spot pools that adopted game lights drive (rig.adoptLights). Each pool light is owned
  // on its own so setEnabled(false) zeroes it.
  const poolCaps = { point: quality.lampLights.dynamic, spot: 2, spotShadows: 1, ...poolOptions };
  for (const key of ['point', 'spot', 'spotShadows']) {
    const n = poolCaps[key];
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`createDirectedLighting: pools.${key} must be a whole number of lights, 0 or more, got ${String(n)}. Cause: pool sizes are fixed when the rig is created. Fix: pass e.g. pools: { point: 4, spot: 2, spotShadows: 1 }, or leave pools.${key} out for the default.`);
    }
  }
  const adoptionSkips = [];
  const adopter = createLightAdopter({ scene, ledger, caps: poolCaps, enabled: () => enabled, skips: adoptionSkips, context: ctx });
  for (const l of [...adopter.pools.point, ...adopter.pools.spot]) {
    owned.add(l);
    if (l.target) owned.add(l.target);
  }
  scene.traverse((o) => { if (!gameObjects.has(o)) owned.add(o); });

  // Gives the game's meshes sun shadows: on the first update and every 60th after, each mesh not
  // owned by the kit and not yet given them casts and receives, unless every material slot is transparent.
  // A skipped mesh (all transparent, no material, or merged) is tested again on later scans. Weak, so a
  // mesh the game drops is not kept alive here.
  const shadowSeen = new WeakSet();
  // Game meshes the last scan found in the scene. One missing on the next scan (and in no level) left the
  // game: its ledger records are dropped, so the ledger does not keep it alive or write into it on toggle.
  const tracked = new Set();
  let shadowFrame = 0;
  const giveShadows = (o) => {
    if (!o.material || o.userData.mergedShadow) return;
    const slots = Array.isArray(o.material) ? o.material : [o.material];
    if (slots.every((m) => !m || m.transparent)) return;
    shadowSeen.add(o);
    // While disabled (rig.adoptMaterials can run then) the flags are recorded and wait for reapply.
    for (const key of ['castShadow', 'receiveShadow']) {
      if (o[key]) continue;
      ledger.set(o, key, true);
      if (!enabled) o[key] = ledger.original(o, key);
    }
  };
  const scanShadows = () => {
    const present = new Set();
    scene.traverse((o) => {
      if (!o.isMesh || owned.has(o)) return;
      present.add(o);
      if (autoShadows && !shadowSeen.has(o)) giveShadows(o);
    });
    const roots = levelRoots();
    for (const o of tracked) {
      if (present.has(o)) continue;
      // A level's meshes keep their records until removeLevel (which forgets them), even out of the scene.
      if (roots.some((r) => isUnder(o, r))) continue;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const orphanMats = mats.filter((m) => m && adoptedMaterials.has(m));
      // Write original values back before forgetting, so a mesh the game re-adds later does not keep kit
      // materials or shadow flags even after setEnabled(false) or dispose().
      if (Array.isArray(o.material)) ledger.restore(o.material);
      ledger.restore(o);
      ledger.restore(o.userData);
      for (const m of orphanMats) {
        adoptedMaterials.delete(m);
        m.dispose();
      }
      shadowSeen.delete(o);
    }
    tracked.clear();
    for (const o of present) tracked.add(o);
  };

  // Levels merge into shadow/depth proxies through the ledger; actors stay unmerged with contact shadows.
  // With autoShadows a level's meshes get their shadow flags first, as the scan would give them.
  const levels = createLevels({
    scene,
    sun: () => sky.sun,
    // Depth proxies feed the kit's AO prepass and mirror, which only post: 'kit' builds.
    occlusionScene: kitPost ? occlusionScene : null,
    quality,
    contact,
    ledger,
    owned,
    prepare: autoShadows ? (o) => { if (!shadowSeen.has(o)) giveShadows(o); } : null,
  });
  let warnedRegisterStatic = false;

  // Before/after toggle. While disabled the ledger holds the game's values and update() runs no kit system.
  let enabled = true;
  // rig.dispose() ran: the kit is out of the scene for good.
  let disposed = false;
  // Kit-owned objects hidden by setEnabled(false), with the visibility (and light intensity) each had.
  const hidden = new Map();
  const hideOwned = () => {
    for (const o of owned) {
      hidden.set(o, { visible: o.visible, intensity: o.isLight ? o.intensity : undefined });
      o.visible = false;
      if (o.isLight) o.intensity = 0;
    }
  };
  const showOwned = () => {
    for (const [o, was] of hidden) {
      // Left rig.owned while disabled (e.g. removeLevel disposed its proxies): nothing to show again.
      if (!owned.has(o)) continue;
      o.visible = was.visible;
      if (o.isLight) o.intensity = was.intensity;
    }
    hidden.clear();
  };

  // Contact shadows and shadow god rays hold the sun post was built with, so a new sun needs a new
  // post. Live settings (grade, custom LUT, sharpness, fog, DoF, aberration, ray tracing) carry over.
  const rebuildPost = () => {
    const old = post;
    const next = buildPost();
    next.gradeAmount.value = old.gradeAmount.value;
    next.sharpness.value = old.sharpness.value;
    if (old.customLut.activeTexture) next.setCustomLUT(old.customLut.activeTexture, old.customLut.size.value);
    if (old.volumetricFog && next.volumetricFog && old.volumetricFog.intensity && next.volumetricFog.intensity) {
      next.volumetricFog.intensity.value = old.volumetricFog.intensity.value;
    }
    if (old.dof && next.dof) for (const key of ['focusDistance', 'focalLength', 'bokehScale']) next.dof[key].value = old.dof[key].value;
    if (old.chromaticAberration && next.chromaticAberration) next.chromaticAberration.value = old.chromaticAberration.value;
    // The tracer's AO and shadow terms join the new post's own (GTAO, contact shadows) in one context.
    if (raytracing) next.setRayTracing(raytracing);
    old.dispose();
    post = next;
    // createPost reset the renderer's exposure to the bare tone base; put back daylight's hour, gain and adaptation.
    daylight.setAdaptation(daylight.adaptation);
  };

  // sun: 'drive' without a game sun at creation: watch for one on the shadow-scan cadence and switch once.
  const findLateSun = () => {
    if (sunMode !== 'drive' || sunSource !== 'kit') return;
    const found = [];
    scene.traverse((o) => { if (o.isDirectionalLight && !owned.has(o)) found.push(o); });
    const next = pickSun(found);
    if (!next) return;
    const target = next.target;
    const removed = sky.setSun(next);
    applySunShadowFilter(next);
    // A replacement target the sky added is the kit's; the game's own target stays the game's.
    if (next.target !== target) own(next.target);
    if (removed) { owned.delete(removed); owned.delete(removed.target); }
    sunSource = 'game';
    levels.showTo(next);
    for (const l of found) if (l !== next && !otherSuns.includes(l)) otherSuns.push(l);
    const listed = otherSuns.indexOf(next);
    if (listed !== -1) otherSuns.splice(listed, 1);
    if (kitPost) rebuildPost();
    console.warn(`directed-lighting: now driving the game's DirectionalLight "${next.name || next.uuid}" as the sun and removed the kit's own sun (sun: 'drive'). Cause: the light was added after createDirectedLighting, so the kit lit the scene with its own sun until now and materials recompile once. Fix: add your sun before creating the rig, or pass sun: 'add' to keep both or sun: 'none' to keep only yours.`);
  };

  // overhaul: the take-over steps (adoptMaterials, adoptLights, addActor, addLevel) applied to a root, the
  // same calls a game would make by hand. `overhaulDone` accumulates what overhaul added across calls.
  const overhaulDone = overhaulConfig ? { levels: [], actors: [] } : null;
  // overhaul.actors entries not found yet: each becomes an actor once it is in the scene or a prepared root.
  const pendingActors = overhaulConfig ? [...overhaulConfig.actors] : [];
  const warnedPending = new WeakSet();
  const warnedWholeClips = new WeakSet();

  const levelRoots = () => levels.levels.flatMap((l) => (Array.isArray(l) ? l : [l]));

  function takeOver(root, { animations = [], actors = [], fromPrepare = false } = {}) {
    // 1. Materials first, so levels merge from the final material state.
    rig.adoptMaterials(root);

    // 2. Every point and spot light (a skipped one is not retried, so a repeat call warns nothing new).
    const tried = new Set(adoptionSkips.map((s) => s.light));
    const lights = [];
    root.traverse((o) => { if ((o.isPointLight || o.isSpotLight) && !owned.has(o) && !tried.has(o)) lights.push(o); });
    if (lights.length) rig.adoptLights(lights);

    // 3. Actors: skinned meshes (as their armature), objects animation tracks name, and listed ones.
    // At creation (root is the scene) each top-level child is classified as rig.prepareGLTF(child) would,
    // so a model gets the same actors either way.
    const scopeOf = (o) => (root === scene ? topChild(o, scene) : root);
    const found = new Set();
    const boneActor = new Map();
    root.traverse((o) => {
      if (!o.isSkinnedMesh || owned.has(o)) return;
      const actor = skinnedActor(o, scopeOf(o));
      found.add(actor);
      if (o.skeleton) for (const b of o.skeleton.bones) if (b) boneActor.set(b, actor);
    });
    for (const clip of animations) {
      // Once per clip per rig: overhaul.animations runs on every root, and repeat calls must stay quiet.
      let warnedWhole = warnedWholeClips.has(clip);
      for (const track of clip.tracks) {
        let parsed;
        try { parsed = THREE.PropertyBinding.parseTrackName(track.name); } catch { continue; }
        // Resolves names and uuids the way AnimationMixer does; a clip for another model resolves to nothing.
        const node = THREE.PropertyBinding.findNode(root, parsed.nodeName);
        if (!node || owned.has(node)) continue;
        if (node === root || node === scene) {
          if (!warnedWhole) {
            warnedWhole = true;
            warnedWholeClips.add(clip);
            console.warn(`directed-lighting: overhaul ignored track "${track.name}" of clip "${clip.name}" when looking for actors. Cause: it animates ${node === scene ? 'the scene' : `the root ${label(root)}`} itself, which cannot be one actor without making every level move. Fix: name the object that moves in the track (e.g. "door.rotation[y]"), or call rig.addActor(object) on the moving part yourself.`);
          }
          continue;
        }
        // A bone moves its skinned mesh's actor; a loose bone chain moves as its first non-bone ancestor.
        const scope = scopeOf(node);
        let actor = boneActor.get(node) || node;
        while (actor.isBone && actor.parent && actor !== scope && actor.parent !== root && !boneActor.has(actor)) actor = actor.parent;
        found.add(boneActor.get(actor) || actor);
      }
    }
    for (let i = pendingActors.length - 1; i >= 0; i--) {
      const a = pendingActors[i];
      if (isUnder(a, root) || isUnder(a, scene)) { found.add(a); pendingActors.splice(i, 1); continue; }
      if (fromPrepare && !warnedPending.has(a)) {
        warnedPending.add(a);
        console.warn(`directed-lighting: overhaul.actors entry ${label(a)} is not in the scene or under the model rig.prepareGLTF was given, so it is not an actor yet. Cause: it belongs to a model not loaded or added yet, or it was never added to the scene. Fix: scene.add the model that holds it and pass that model to rig.prepareGLTF (it becomes an actor then), or call rig.addActor(object) once it is in the scene.`);
      }
    }
    for (const a of actors) {
      if (isUnder(a, root)) { found.add(a); continue; }
      console.warn(`directed-lighting: rig.prepareGLTF actors entry ${label(a)} is not under the root it was given, so it was not made an actor. Cause: it belongs to another model, or the wrong object was listed. Fix: pass it with the prepareGLTF call of the model that holds it, or call rig.addActor(object) for objects outside any prepared model.`);
    }
    // An object inside another actor already moves with it.
    const inActor = (o, set) => { for (let p = o.parent; p; p = p.parent) if (set.has(p)) return true; return false; };
    const known = new Set([...levels.actors, ...found]);
    const newActors = [...found].filter((a) => !inActor(a, known));
    for (const a of newActors) known.add(a);
    const moving = (o) => known.has(o) || inActor(o, known);

    // 4. Levels: each remaining top-level child holding opaque meshes. A child with an actor inside stays a level
    // (addLevel merges it without the actor); one already merged, or under a merged level, is left as it is.
    const roots = levelRoots();
    const newLevels = [];
    for (const child of root.children) {
      if (owned.has(child) || moving(child) || levels.levels.includes(child)) continue;
      if (roots.some((r) => isUnder(child, r))) continue;
      let opaque = false;
      child.traverse((o) => {
        if (!opaque && o.isMesh && !owned.has(o) && !o.userData.shadowProxy && !moving(o) && isOpaque(o)) opaque = true;
      });
      if (!opaque) continue;
      const inner = roots.find((r) => isUnder(r, child));
      if (inner) {
        console.warn(`directed-lighting: overhaul left ${label(child)} out of the levels. Cause: it holds ${label(inner)}, which is already a level, and merging both would cast its shadows twice. Fix: call rig.removeLevel on the inner root before overhaul reaches this model, or rig.addLevel the rest of its meshes yourself.`);
        continue;
      }
      newLevels.push(child);
    }
    // 5. Actors before levels: addLevel then leaves their meshes out of the merge, so no level is built twice.
    for (const a of newActors) {
      rig.addActor(a);
      if (!overhaulDone.actors.includes(a)) overhaulDone.actors.push(a);
    }
    for (const level of newLevels) {
      rig.addLevel(level);
      if (!overhaulDone.levels.includes(level)) overhaulDone.levels.push(level);
    }
  }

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
    froxelFog: froxel,
    volumes: volumeManager,
    occlusionScene,
    mirror,
    /** How post-processing works: 'kit' renders the frame, 'node' hands out outputNode(), 'none' is lighting only. */
    postMode,
    /** The kit's post (createPost) with post: 'kit', else null. A late sun switch replaces it. */
    get post() { return post; },
    daylight,
    weather,
    warmup,
    get autoExposure() { return getActiveAutoExposure(); },
    autoScaler,
    budget,
    get profiler() { return budget ? budget.profiler : null; },
    probeManager,
    get probes() { return probeManager.grids; },
    reflectionProbes: reflectionProbeMgr,
    contact,
    debugViews,
    get raytracing() { return raytracing; },
    get pathtraced() { return pathtraced; },
    get lightmapper() { return lightmapper; },
    ledger,
    owned,
    respected,
    /** Which light daylight drives: the game's, the kit's own, or none (`sun: 'none'`). */
    get sunSource() { return sunSource; },
    /** The game's directional lights the kit does not drive. */
    otherSuns,
    /** The `sun` option in effect: 'drive', 'add' or 'none'. */
    sunMode,
    /** The `fillScale` option: what the kit multiplies the game's ambient and hemisphere fills by. */
    fillScale,
    /** The `worldScale` option: scene units per metre. */
    worldScale,
    /** Calls since creation of update, render, adoptLights, adoptMaterials, addLevel and addActor. */
    calls,
    /** @internal Marks an object the kit added after construction (and its descendants) as kit-owned. */
    own,

    /** The kit's fixed light pools that adopted game lights drive (sizes from the `pools` option). */
    pools: adopter.pools,
    /** Every `{ light, reason }` adoptLights has skipped ('pool full' or 'unsupported type') and not adopted since. */
    adoptionSkips,

    /**
     * Hands the game's PointLights and SpotLights to the kit's fixed pools, so adding lights never
     * recompiles shaders. Each adopted light reads 0 and stops casting shadows; the pool follows its
     * world position, colour, intensity, distance, visibility and (spots) target, angle, penumbra and map
     * every update, so game code that animates it keeps working. setEnabled(false) gives the lights back.
     * Shadowed spots get the pool's castShadow slots first (capped by pools.spotShadows); adopted point
     * lights lose their shadows. A light the game removes from the scene goes dark.
     * Caveat: while adopted, game code that reads `light.intensity` gets 0 (so do clone() and toJSON());
     * the value it last wrote is in `light.userData.directedLighting.intensity`. Adopting a light twice does
     * nothing.
     * Caveat: a spot with a `map` (cookie) recompiles shaders on adoption and whenever a pool slot switches
     * between a textured and an untextured spot, because three's light set hash includes the map (warns once
     * per light). Give every adopted spot the same map, or keep textured spots unadopted.
     */
    adoptLights(lights) {
      calls.adoptLights++;
      return adopter.adopt(lights);
    },

    /** True while `light` is adopted into the kit's pools. */
    isAdopted(light) {
      return adopter.isAdopted(light);
    },

    /** Gives adopted lights (all of them without an argument) back to the game with their last intensity. */
    releaseLights(lights) {
      adopter.release(lights);
    },

    /** Level roots currently merged into shadow and depth proxies. */
    levels: levels.levels,
    /** Objects that move: never merged, each with a contact-shadow footprint. */
    actors: levels.actors,

    /** Merges `root`'s static meshes (actors excluded) into one set of shadow and depth proxies. */
    addLevel(root) {
      calls.addLevel++;
      levels.addLevel(root);
      if (raytracing) raytracing.rebuild(scene);
    },

    /** Removes and disposes `root`'s proxies and restores its meshes' shadow flags. */
    removeLevel(root) {
      levels.removeLevel(root);
      if (raytracing) raytracing.rebuild(scene);
    },

    /** Marks `object` as moving: takes it out of any level merge and gives it a contact shadow. */
    addActor(object) {
      calls.addActor++;
      levels.addActor(object);
    },

    /** Stops treating `object` as moving; a level it sits under merges it again. */
    removeActor(object) { levels.removeActor(object); },

    /** @deprecated Renamed `addLevel`. */
    registerStatic(meshes) {
      if (!warnedRegisterStatic) {
        warnedRegisterStatic = true;
        console.warn('directed-lighting: registerStatic is renamed addLevel and will be removed. Cause: this code was written for an older version of the kit. Fix: call rig.addLevel(root) with the static level root (or the same mesh list), and rig.addActor(object) for anything that moves.');
      }
      if (!meshes || !meshes.length) return;
      rig.addLevel(meshes);
    },

    /**
     * Detects glass, water and foliage material slots and lists them (`detected`), wires trace stand-ins and
     * shadow flags, and extracts emissive meshes. It swaps no materials: hand them over with adoptMaterials.
     * With overhaul it then takes the root over (see takeOver), reading gltf.animations plus `opts.animations`
     * and `opts.actors` (entries must be under the root). Repeat calls on a root add nothing new.
     */
    prepareGLTF(gltfOrRoot, opts = {}) {
      const { actors = [], animations = [], ...rest } = opts;
      const result = prepareGLTF(gltfOrRoot, rig, rest);
      if (!overhaulDone) {
        if (actors.length || animations.length) {
          console.warn('directed-lighting: rig.prepareGLTF ignored its actors and animations options. Cause: they only steer overhaul, and this rig was created without it. Fix: pass overhaul: true to createDirectedLighting, or call rig.addActor(object) for each moving object yourself.');
        }
        return result;
      }
      const { root } = result;
      let top = root;
      while (top.parent) top = top.parent;
      // A loose root (prepareGLTF before scene.add) merges at its own transform, which is fine for the usual
      // scene.add into the scene; a root attached under some other graph merges at that graph's transform.
      if (root.parent && top !== scene) {
        console.warn(`directed-lighting: overhaul took over ${label(root)} while it sits under ${label(top)}, outside the rig's scene. Cause: the model was attached to another group or scene, so level shadows are merged at that group's current world transform and the model's adopted lights stay dark until it reaches the rig's scene. Fix: add that group to the rig's scene before calling rig.prepareGLTF, or call rig.prepareGLTF on the loose model and add it afterwards.`);
      }
      const clips = [...(gltfOrRoot && gltfOrRoot.scene && Array.isArray(gltfOrRoot.animations) ? gltfOrRoot.animations : []), ...overhaulConfig.animations, ...animations];
      takeOver(root, { animations: clips, actors, fromPrepare: true });
      return result;
    },

    /** What overhaul has made levels and actors so far, across calls; null without overhaul. */
    get overhaul() {
      return overhaulDone && { levels: [...overhaulDone.levels], actors: [...overhaulDone.actors] };
    },

    /**
     * Hands the game's materials to the kit: each glass, water or foliage slot (per index on multi-material
     * meshes) gets the kit's material, keeping authored maps, unless that would pass 16 samplers. Swaps and
     * shadow flags go through the ledger, so setEnabled(false) gives the game its materials back. Upgraded
     * materials keep the game's lights (no lightsNode) and the scene's environment (no envMap). The sampler
     * check counts this rig's scene, so it may run before the model is added. Kit-owned meshes and kit-made
     * materials are left alone; a mixed glass and opaque mesh keeps casting shadows.
     */
    adoptMaterials(gltfOrRoot, opts = {}) {
      calls.adoptMaterials++;
      const root = gltfOrRoot && gltfOrRoot.scene ? gltfOrRoot.scene : gltfOrRoot;
      // The shadow scan gives these meshes their flags first, so it never overrides the upgrade's own later.
      if (autoShadows && root && root.traverse) {
        root.traverse((o) => { if (o.isMesh && !owned.has(o) && !shadowSeen.has(o)) giveShadows(o); });
      }
      const result = adoptMaterials(gltfOrRoot, { context: ctx, sunDir: sky.sunDir, ledger, enabled: () => enabled, scene, owned, ...opts });
      for (const u of result.upgraded) adoptedMaterials.add(u.to);
      return result;
    },

    applyLook(presetOrId) {
      return applyLookPreset(presetOrId, { daylight, weather, sky, post: lookPost(), context: ctx });
    },

    exportLook(name = 'Custom Look') {
      return serializeLook({ name, daylight, weather, sky, post: lookPost(), context: ctx });
    },

    /**
     * post: 'node' only. Returns the kit's bloom, tone mapping, LUT and live grading, vignette and grain
     * over `colorNode`, for your RenderPipeline's outputNode (with `outputColorTransform = false`).
     * Each call builds a fresh graph on the same grade uniforms.
     */
    outputNode(colorNode) {
      if (postMode !== 'node') {
        throw new Error(`rig.outputNode: needs post: 'node', but this rig was created with post: '${postMode}'. Cause: only post: 'node' hands its stages to your own RenderPipeline. Fix: pass post: 'node' to createDirectedLighting${kitPost ? ', or keep post: \'kit\' and call rig.render()' : ''}.`);
      }
      if (!colorNode || !colorNode.isNode) {
        throw new Error(`rig.outputNode: expected a TSL node for the scene colour, got ${String(colorNode)}. Cause: a texture or plain value was passed. Fix: pass your scene pass colour, e.g. rig.outputNode(pass(scene, camera).getTextureNode('output')).`);
      }
      const built = createPostNode(colorNode, quality, {
        config: postConfig,
        context: ctx,
        gradeAmount: nodeGrade.gradeAmount,
        customLut: nodeGrade.customLut,
      });
      postNodes.push(built);
      const graded = built.node;
      // While disabled, the game's own output, as a pipeline with outputColorTransform would draw it: the
      // live renderer tone mapping, exposure and output colour space, which the revert gave back to the game.
      const before = renderOutput(colorNode, null, null);
      return mix(before, graded, enabledFactor);
    },

    /** False while setEnabled(false) shows the game's original look. */
    get enabled() { return enabled; },

    /**
     * Before/after toggle on the same camera. false reverts every ledger write (the game's environment,
     * fog, lights, shadow flags, tone mapping and exposure), hides every kit-owned object, zeroes kit
     * lights, stops update() running kit systems (so time of day pauses), and makes render() call
     * renderer.render(scene, camera) (post: 'kit'). true reapplies all of it. post: 'node': your pipeline
     * still renders rig.outputNode() graphs, which pass the colour through with the game's tone mapping
     * while disabled.
     */
    setEnabled(on) {
      on = !!on;
      if (disposed || on === enabled) return;
      enabled = on;
      if (enabledFactor) enabledFactor.value = on ? 1 : 0;
      if (!on) {
        ledger.revert();
        hideOwned();
        return;
      }
      ledger.reapply();
      showOwned();
      // Daylight writes exposure straight to its target each apply, so reapply restored a stale base value.
      if (privateExposure) matchExposure();
      else daylight.setAdaptation(daylight.adaptation);
    },

    /** Installs a `.cube` LUT on the kit's grading: its post, or every outputNode() graph (null reverts). */
    setCustomLUT(lutTexture, size) {
      if (post) return post.setCustomLUT(lutTexture, size);
      if (nodeGrade) return nodeGrade.setCustomLUT(lutTexture, size);
      throw new Error("rig.setCustomLUT: post: 'none' has no grading. Cause: the game renders its own frame, so the kit applies no LUT. Fix: pass post: 'kit' or 'node' to createDirectedLighting, or apply the LUT in your own pipeline.");
    },

    setDebugView(mode) {
      return debugViews.setMode(mode);
    },

    /** Adds a diffuse `LightProbeGrid` (instance or config) to the scene and progressive bake queue. */
    addProbeGrid(gridOrConfig) {
      const grid = gridOrConfig && gridOrConfig.isObject3D
        ? gridOrConfig
        : createProbeGrid({ ...(gridOrConfig || {}), renderer, context: ctx });
      if (!grid.parent) scene.add(grid);
      own(grid);
      probeManager.add(grid);
      return grid;
    },

    /** Removes a diffuse `LightProbeGrid` from the scene and bake queue. */
    removeProbeGrid(grid) {
      if (!grid) return;
      probeManager.remove(grid);
      grid.removeFromParent();
      owned.delete(grid);
      if (typeof grid.dispose === 'function') grid.dispose();
    },

    /** Synchronously bakes all pending diffuse `LightProbeGrid`s (hiding actors automatically). */
    bakeProbes(batchSize = 64) {
      return probeManager.bakeAll(batchSize);
    },

    /** Adds a local parallax-corrected reflection probe volume (instance or config). */
    addReflectionProbe(probeOrConfig) {
      const probe = probeOrConfig && typeof probeOrConfig.capture === 'function'
        ? probeOrConfig
        : createReflectionProbe({ pmrem: true, ...(probeOrConfig || {}) });
      reflectionProbeMgr.add(probe);
      return probe;
    },

    /** Removes and disposes a local reflection probe volume by id or instance. */
    removeReflectionProbe(idOrProbe) {
      const target = reflectionProbeMgr.probes.find((p) => p === idOrProbe || p.id === idOrProbe);
      reflectionProbeMgr.remove(idOrProbe);
      if (target) target.dispose();
    },

    /** Captures all registered local reflection probes, automatically hiding dynamic actors. */
    captureReflectionProbes({ hidden: extraHidden = [] } = {}) {
      reflectionProbeMgr.captureAll(renderer, scene, { hidden: [...levels.actors, ...extraHidden] });
    },

    /** Returns the top-2 overlapping local reflection probes + fallback weight for `position`. */
    selectReflectionAt(position) {
      return reflectionProbeMgr.selectAt(position);
    },

    /** Sets unified wind direction (degrees, radians, or `[x, z]` vector), strength (`>= 0`), and/or gust multiplier (`>= 0`). */
    setWind(opts = {}) {
      setContextWind({ ...opts, context: ctx });
    },

    /** Current unified wind state on this rig's context. */
    get wind() {
      return {
        toward: [ctx.wind.toward.value.x, ctx.wind.toward.value.y],
        strength: ctx.wind.strength.value,
        gust: ctx.wind.gust ? ctx.wind.gust.value : 1,
      };
    },

    /** Drives the 0..1 sandstorm atmospheric state (fog thickening & tan shift, sky desaturation, pale dimmed sun). */
    setSandstorm(amount, opts = {}) {
      sky.setSandstorm(amount, opts);
    },

    /** Current 0..1 sandstorm amount. */
    get sandstorm() { return sky.sandstorm; },

    /** Notifies temporal exposure metering (and world velocity / froxel fog) of a hard camera cut for instant frame-1 snap. */
    notifyCameraCut() {
      const ae = getActiveAutoExposure();
      if (ae && typeof ae.notifyCut === 'function') ae.notifyCut();
      else if (ae && typeof ae.reset === 'function') ae.reset();
      if (post && post.worldVelocity) post.worldVelocity.reset();
    },

    /** Live post-process Look-Dev diagnostic overlay (`'none'`, `'false-color'`, `'clipping'`), zero rebuilds. */
    setOverlay(mode) {
      if (!post || typeof post.setOverlay !== 'function') return 'none';
      return post.setOverlay(mode);
    },

    /** Asynchronously pre-warms WebGPU render & compute pipelines using r187 `compileAsync`/`compileComputeAsync`. */
    async prewarm(opts = {}) {
      const extraCompute = [
        ...(froxel && froxel.supported ? froxel.computeNodes : []),
        ...(post && post.exposureMeter && post.exposureMeter.supported ? post.exposureMeter.computeNodes : []),
      ];
      const userCompute = opts.computeNodes ? (Array.isArray(opts.computeNodes) ? opts.computeNodes : [opts.computeNodes]) : [];
      const res = await prewarmPipelines(renderer, scene, camera, {
        ...opts,
        computeNodes: [...extraCompute, ...userCompute],
      });
      if (budget && budget.profiler) budget.profiler.reset();
      return res;
    },

    inspectMaterials(opts) {
      return inspectMaterials(scene, opts);
    },

    /** Builds & attaches real-time GPU BVH ray-traced sun shadows and RTAO to `scenePass`. */
    async enableRayTracing(opts = {}) {
      if (!kitPost) {
        throw new Error(`rig.enableRayTracing: needs post: 'kit', but this rig was created with post: '${postMode}'. Cause: ray-traced shadows and RTAO attach to the kit's scene pass. Fix: pass post: 'kit' to createDirectedLighting.`);
      }
      if (raytracing) { raytracing.dispose(); raytracing = null; }
      raytracing = await createRayTracedLighting(scene, opts);
      post.setRayTracing(raytracing);
      return raytracing;
    },

    /** Toggles WebGPU path-traced reference mode (with optional split-screen wipe & denoiser). */
    async enablePathTracing(on = true, opts = {}) {
      if (!on) {
        if (pathtraced) { pathtraced.dispose(); pathtraced = null; }
        return null;
      }
      if (pathtraced) return pathtraced;
      if (!kitPost) {
        throw new Error(`rig.enablePathTracing: needs post: 'kit', but this rig was created with post: '${postMode}'. Cause: the path-traced reference replaces the frame the kit renders. Fix: pass post: 'kit' to createDirectedLighting.`);
      }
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

    /**
     * Advances the kit one frame. The sky dome and starfield are centred on the camera every call, so they
     * stay inside camera.far wherever the camera goes. `target` centres the sun's shadow map (for example on
     * the player); without it the shadow follows the camera too.
     */
    update(dt = 1 / 60, { target = null } = {}) {
      calls.update++;
      const now = typeof performance !== 'undefined' ? performance.now() : lastFrameMs + dt * 1000;
      const frameMs = now - lastFrameMs;
      lastFrameMs = now;
      // Disabled: no kit system runs, so nothing re-dims, re-flags or re-exposes what the revert restored.
      // The shadow-scan counter pauses too and resumes where it left off.
      if (!enabled) return;

      const stepDt = still || pathtraced ? 0 : Math.min(dt, 0.1);
      if (!pathtraced) {
        daylight.update(stepDt);
        weather.update(daylight.hour);
        if (dust && typeof dust.update === 'function') dust.update(stepDt);
        autoScaler.sample(frameMs, now, { gpuMs: budget && budget.profiler && budget.profiler.supported && budget.profiler.samples > 0 ? budget.profiler.lastGpuMs : null });
        if (budget) budget.sample({ cpuMs: frameMs, nowMs: now });
        if (!probeManager.done) probeManager.step(probesPerFrame);
      }
      fitSky();
      camera.getWorldPosition(eye);
      sky.follow(target || eye, eye);
      if (raytracing) raytracing.update(sky.sunDir);
      let volumeExposure = 1;
      if (volumeManager.zones.length > 0 && !pathtraced) {
        const vol = volumeManager.sample(eye, volumeStack);
        volumeExposure = vol.exposure ?? 1;
        if (sky.uniforms && sky.uniforms.fogScale) sky.uniforms.fogScale.value = vol.fogDensityScale ?? 1;
        if (ctx.hourly && ctx.hourly.bloomGain) ctx.hourly.bloomGain.value = vol.bloomGain ?? 1;
        if (vol.envIntensity != null && !respected.environment) {
          ledger.set(scene, 'environmentIntensity', vol.envIntensity);
        }
        if (vol.indirectTint != null && ctx.probeTint && ctx.probeTint.value) {
          ctx.probeTint.value.set(vol.indirectTint).multiplyScalar(vol.indirectIntensity ?? 1);
        }
        if (vol.liveGrade && ctx.liveGrade) {
          for (const [k, v] of Object.entries(vol.liveGrade)) {
            const slot = ctx.liveGrade[k];
            if (!slot) continue;
            if (slot.value && slot.value.isColor) slot.value.set(v);
            else if (typeof v === 'number') slot.value = v;
          }
        }
      }
      if (reflectionProbeMgr.probes.length > 0 && !respected.environment) {
        const sel = reflectionProbeMgr.selectAt(eye);
        const wantEnv = sel.primary && sel.primaryWeight >= 0.5 ? sel.primary.texture : env;
        if (wantEnv && wantEnv !== currentEnvTex) {
          currentEnvTex = wantEnv;
          ledger.set(scene, 'environment', wantEnv);
        }
      }
      const activeAE = getActiveAutoExposure();
      if (activeAE && activeAE.supported && typeof activeAE.step === 'function') {
        // GPU pre-tonemap exposure metering handles eye adaptation on GPU before tone mapping
        activeAE.step(stepDt);
        if (daylight.setAdaptation && daylight.adaptation !== volumeExposure) {
          daylight.setAdaptation(volumeExposure);
        }
      } else if (activeAE && activeAE.enabled && !pathtraced) {
        const estLuma = 0.2 + sky.uniforms.air.value * 0.45;
        const gain = activeAE.update(stepDt, { estimatedLuminance: estLuma }) * volumeExposure;
        if (daylight.setAdaptation) daylight.setAdaptation(gain);
        else renderer.toneMappingExposure = renderer.toneMappingExposure * gain;
      } else if (daylight.setAdaptation && daylight.adaptation !== volumeExposure) {
        daylight.setAdaptation(volumeExposure);
      }
      matchExposure();
      // The kit only renders with post: 'kit'; otherwise frames are counted here.
      if (!kitPost) warmup.step();
      levels.update();
      // The raw dt, so pools fade at real-time speed even in still mode.
      adopter.update(camera, dt);
      if (contact) contact.commit();
      if (shadowFrame++ % 60 === 0) {
        findLateSun();
        dimFills();
        scanShadows();
      }
    },

    render() {
      calls.render++;
      if (postMode === 'node') {
        throw new Error("rig.render: post: 'node' renders through your pipeline; call renderPipeline.render() and set pipeline.outputColorTransform = false. Cause: with post: 'node' the kit builds no pipeline of its own. Fix: set pipeline.outputNode = rig.outputNode(scenePassColour) and call pipeline.render() each frame instead of rig.render(), or pass post: 'kit' to let the kit render.");
      }
      if (postMode === 'none' || !enabled) {
        renderer.render(scene, camera);
        return;
      }
      if (pathtraced) {
        pathtraced.render();
      } else {
        post.render();
        warmup.step();
        if (budget && budget.profiler) budget.profiler.tick();
      }
    },

    /**
     * Read-only integration report: each item is pass, warn or fail with a `fix` to apply as written.
     * `ok` is false only when an item fails. See runChecks in check.js.
     */
    check() {
      return runChecks(rig);
    },

    audit() {
      const activeBackend = renderer && renderer.backend && renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
      const base = createAudit({
        renderer, scene, camera, quality, name: presetKey, settingsChanged: changed,
        upscale, post, daylight, weather, sky, backend: activeBackend, context: ctx,
      });
      return {
        ...base(),
        samplers: inspectMaterials(scene),
        autoScaler: autoScaler.stats(),
        debugView: debugViews.mode,
        overlay: post && post.overlay ? post.overlay : 'none',
        raytracing: !!raytracing,
        froxelFog: !!(froxel && froxel.supported),
        activeVolumes: volumeManager.zones.length,
        probeGrids: probeManager.grids.length,
        reflectionProbes: reflectionProbeMgr.probes.length,
        gpuExposureMeter: !!(post && post.exposureMeter && post.exposureMeter.supported),
        budget: budget ? budget.report({ preset: presetKey, quality }) : null,
        pathtraced: pathtraced ? { stage: pathtraced.stage, samples: pathtraced.samples } : null,
      };
    },

    /**
     * Takes the kit out of the game for good (scene switches, hot reload): gives back every value the ledger
     * recorded (environment, fog, lights, shadow flags, materials, tone mapping and exposure; while disabled
     * the game's values are already in place and are left as they are), removes every kit-owned object from
     * the scene and frees what the kit created, and clears globalThis.__directedLighting if it is this rig.
     * Safe to call twice. Afterwards update() does nothing and render() calls renderer.render(scene, camera).
     */
    dispose() {
      if (disposed) return;
      disposed = true;
      if (enabled) ledger.revert();
      enabled = false;
      if (enabledFactor) enabledFactor.value = 0;
      if (pathtraced) { pathtraced.dispose(); pathtraced = null; }
      if (raytracing) { raytracing.dispose(); raytracing = null; }
      if (lightmapper) { lightmapper.dispose(); lightmapper = null; }
      // After the revert: unloading levels then leaves the game's flags and only drops their ledger records.
      levels.dispose();
      adopter.release();
      debugViews.dispose();
      if (post) { post.dispose(); post = null; }
      if (budget) budget.dispose();
      reflectionProbeMgr.dispose();
      if (froxel) froxel.dispose();
      for (const pn of postNodes) pn.dispose();
      postNodes.length = 0;
      if (nodeGrade) nodeGrade.dispose();
      if (mirror && mirror.dispose) mirror.dispose();
      if (dust) dust.dispose();
      if (contact) contact.dispose();
      sky.dispose();
      // Materials created by adoptMaterials (game meshes were already restored by ledger.revert() or while disabled).
      for (const m of adoptedMaterials) m.dispose();
      adoptedMaterials.clear();
      // Everything left that the kit added (sky, stars, sun, pools, proxies, contact mesh, sun target).
      for (const o of owned) {
        o.removeFromParent();
        if (o.geometry) o.geometry.dispose();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) m.dispose();
        if (o.isLight && typeof o.dispose === 'function') o.dispose();
      }
      owned.clear();
      hidden.clear();
      tracked.clear();
      pendingActors.length = 0;
      if (globalThis.__directedLighting === rig) delete globalThis.__directedLighting;
    },
  };

  if (Array.isArray(probesOption)) {
    for (const p of probesOption) if (p) rig.addProbeGrid(p);
  }

  // overhaul at creation: whatever the scene holds now (kit-owned objects excluded).
  if (overhaulConfig) takeOver(scene, { animations: overhaulConfig.animations });

  // Headless checks (`npx directed-lighting check`) read the rig from this global. A page that already
  // published its own object with a check function (another rig, or a wrapper) keeps it.
  if (debug === true || (query && query.get('dl-debug') === '1')) {
    const existing = globalThis.__directedLighting;
    if (!(existing && typeof existing === 'object' && typeof existing.check === 'function')) globalThis.__directedLighting = rig;
  }

  return rig;
}
