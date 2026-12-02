// directed-lighting — standalone WebGPU lighting, atmosphere, ray tracing, lightmapping,
// post-processing, look presets, diagnostics, and TSL shader pack (Three.js r187).
export { createLightingContext, defaultContext, DEFAULT_WIND_DIRECTION } from './context.js';
export { createRenderer, queryAdapterLimits, queryAdapterFeatures, detectTier, hasCompute, DEFAULT_LIMITS, OPTIONAL_FEATURES, UnsupportedRendererError } from './renderer.js';
export { QUALITY_PRESETS, SETTINGS, withSettings, optionId, currentOption } from './quality.js';
export { UPSCALE, upscaleSettings, mip, applyMipBias } from './upscale.js';
export { WIND, windUniforms, setWind, windDirection, gustAt, windPush, setInstanceWind, instanceXZ, toInstance } from './wind.js';
export { STILL, createStill } from './still.js';
export { probeTint, installProbeTintPatch, setProbeTint } from './probeTint.js';
export { createProbeGrid, createProbeManager, createReflectionProbe, createReflectionProbeManager } from './probes.js';
export { createWarmup, prewarmPipelines } from './warmup.js';
export { loadEnvironment, createLightingVolumes } from './environment.js';
export { initAreaLights, createAreaLight, makeSpotCookieTexture, createSpotLightPool, createSpotLightController } from './areaLights.js';
export {
  IES_PROFILES,
  PROJECTION_PATTERNS,
  PHOTOMETRIC_REFS,
  ev100FromCamera,
  exposureFromEV100,
  ev100FromExposure,
  illuminanceFromEV100,
  lumensToCandela,
  candelaToLumens,
  createPreExposure,
  parseIESLM63,
  parseIESProfile,
  loadIESProfile,
  makeProceduralIESTexture,
  createIESSpotLight,
  makeProjectionTexture,
  createProjectorLight,
  enableClusteredLighting,
  enableDynamicLighting,
} from './photometric.js';
export {
  VOLUMETRICS,
  makeNoiseTexture3D,
  createGodraysEffect,
  createScreenSpaceGodrays,
  createVolumetricFogVolume,
  createVolumetricPass,
  createVolumetricLightBeam,
  createFroxelVolumetricFog,
} from './volumetrics.js';
export {
  LIVE_GRADE_DEFAULTS,
  EXPOSURE_METER_DEFAULTS,
  createColorGradeUniforms,
  applyLiveColorGrade,
  parseCubeLUT,
  loadCubeLUT,
  createAutoExposure,
  createSceneExposureMeter,
} from './grading.js';
export {
  PASS_BUCKETS,
  LIGHTING_BUDGET_DEFAULTS,
  percentile,
  createGPUProfiler,
  createLightingBudget,
} from './budget.js';
export {
  LOOK_PRESET_VERSION,
  LOOK_THEMES,
  LOOK_THEME_IDS,
  validateLookPreset,
  serializeLook,
  applyLookPreset,
  encodeLookToParam,
  decodeLookFromParam,
} from './presets.js';
export { AUTOSCALER_DEFAULTS, createAutoScaler } from './autoscaler.js';
export { RAYTRACING_DEFAULTS, collectTraceableMeshes, createRayTracedLighting } from './raytracing.js';
export { LIGHTMAP_DEFAULTS, ensureLightmapUVs, createGPULightMapper } from './lightmapper.js';
export {
  SAMPLER_BUDGET_LIMIT,
  DEBUG_VIEWS,
  POST_OVERLAYS,
  arriFalseColorNode,
  channelClippingNode,
  inspectMaterials,
  createDebugViewController,
  createCalibrationRig,
} from './diagnostics.js';
export { createDirectedLighting, prepareGLTF } from './rig.js';
export { runChecks } from './check.js';
export { adoptMaterials } from './adopt.js';
export { createLedger } from './ledger.js';
export {
  ATMOSPHERE,
  DEFAULT_LIGHT,
  PROBES,
  SUN_SHADOW,
  PHYSICAL_SKY_DEFAULTS,
  PHYSICAL_SUN_DEFAULTS,
  SANDSTORM_DEFAULTS,
  kelvinToLinear,
  clearSkyIlluminance,
  sunlightAtElevation,
  createSky,
  createDust,
} from './sky.js';
export { STARFIELD_DEFAULTS, generateStar, generateStarCatalog, createStarfield } from './starfield.js';
export { DAY, sunAt, tiltFor, keysAt, createDaylight } from './daylight.js';
export { WEATHER, createWeather } from './weather.js';
export { STORM_DEFAULTS, createStormSystem } from './storm.js';
export { createTourController, createSunScrubber, createFlashlight, captureScreenshot } from './tour.js';
export { POST, hourly, GRADE_NAMES, makeGradeLUT, makeIdentityLUT, displayOf, createWorldVelocity, createPost, createPostNode, createPostGrade } from './post.js';
export { REFLECT, reflectOutput, reflectBlend, groundReflect, createReflection } from './reflect.js';
export { LAMP_LIGHTS, createLampPools, extractEmissiveSources, createLampPoolController } from './lamps.js';
export {
  SHADOW_ONLY,
  enableShadowLayer,
  solidShadow,
  mergeStillDepth,
  mirrorInstances,
  mergeInstanceShadows,
  mergeStillShadows,
  CONTACT,
  createContactShadows,
  createStaticBundle,
  steadyShadow,
} from './shadows.js';
export { createAudit } from './audit.js';
export { CONTROLS, createControls } from './controls.js';
export * from './shaders/index.js';

/** Default path-tracing configuration (kept tree-shakeable without statically pulling `three-gpu-pathtracer`). */
export const TRACE = {
  bounces: 6,
  samples: 512,
  sky: [1024, 512],
  random: 'sobol',
  transmissiveBackground: 'environment',
  denoise: false,
  wipe: 0,
};

/** Lazily loads `./pathtraced.js` so `three-gpu-pathtracer` is never pulled into consumer bundles unless invoked. */
export async function renderSkyEquirect(renderer, sky, size) {
  const mod = await import('./pathtraced.js');
  return mod.renderSkyEquirect(renderer, sky, size);
}

/** Lazily loads `./pathtraced.js` and builds the WebGPU path-traced reference renderer. */
export async function createPathTraced(options) {
  const mod = await import('./pathtraced.js');
  return mod.createPathTraced(options);
}
