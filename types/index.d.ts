import type * as THREE from 'three/webgpu';

export interface UniformNode<T = any> {
  value: T;
  isNode?: boolean;
}

export interface LiveGradeUniforms {
  temperature: UniformNode<number>;
  tint: UniformNode<number>;
  contrast: UniformNode<number>;
  saturation: UniformNode<number>;
  vibrance: UniformNode<number>;
  lift: UniformNode<number>;
  gamma: UniformNode<number>;
  gain: UniformNode<number>;
  shadowsTint: UniformNode<THREE.Color>;
  highlightsTint: UniformNode<THREE.Color>;
  reset(): void;
}

export interface LightingContext {
  bakedLight: { light: UniformNode<THREE.Color>; lamps: UniformNode<number> };
  surface: {
    parallax: UniformNode<number>;
    wind: UniformNode<number>;
    detail: UniformNode<number>;
    sunVisible: UniformNode<number>;
    wet: UniformNode<number>;
    rain: UniformNode<number>;
    neon: UniformNode<number>;
  };
  hourly: { grades: UniformNode<THREE.Vector3>; bloom: UniformNode<number>; bloomGain: UniformNode<number> };
  mip: { scale: UniformNode<number>; bias: UniformNode<number> };
  wind: { toward: UniformNode<THREE.Vector2>; strength: UniformNode<number>; gust: UniformNode<number> };
  sun: { dir: UniformNode<THREE.Vector3>; strength: UniformNode<number>; colour: UniformNode<THREE.Color>; set: boolean };
  fade: { eye: UniformNode<THREE.Vector3>; frame: UniformNode<number> };
  probeTint: UniformNode<THREE.Color>;
  liveGrade: LiveGradeUniforms;
}

export const DEFAULT_WIND_DIRECTION: [number, number];
export const defaultContext: LightingContext;
export function createLightingContext(options?: { bloomStrength?: number; windToward?: [number, number] }): LightingContext;

export class UnsupportedRendererError extends Error {}
export const DEFAULT_LIMITS: Record<string, number>;
export const OPTIONAL_FEATURES: string[];
export function queryAdapterLimits(desired?: Record<string, number>, powerPreference?: string): Promise<Record<string, number>>;
export function queryAdapterFeatures(candidates?: string[], powerPreference?: string): Promise<string[]>;
export function hasCompute(renderer: THREE.WebGPURenderer): boolean;
export function detectTier(renderer: THREE.WebGPURenderer, options?: {
  limits?: Record<string, number> | null;
  features?: Iterable<string> | null;
  devicePixelRatio?: number;
}): {
  tier: 'ultra' | 'high' | 'medium' | 'low';
  backend: 'webgpu' | 'webgl2';
  compute: boolean;
  reasons: string[];
  features: string[];
  limits: Record<string, number>;
};
export function createRenderer(options?: {
  canvas?: HTMLCanvasElement;
  antialias?: boolean;
  powerPreference?: string;
  allowWebGL?: boolean;
  backend?: 'auto' | 'webgl';
  timestamps?: boolean;
  limits?: Record<string, number>;
  toneMapping?: THREE.ToneMapping;
  toneMappingExposure?: number;
  shadowMapType?: THREE.ShadowMapType;
  unsupportedMessage?: string;
}): Promise<{ renderer: THREE.WebGPURenderer; backend: 'webgpu' | 'webgl2'; compute: boolean; limits: Record<string, number> | null; features: string[]; tier: 'ultra' | 'high' | 'medium' | 'low' }>;

export interface QualityPreset {
  pixelRatio: number;
  renderScale: number;
  textures: '1k' | '2k';
  anisotropy: number;
  parallax: number;
  tilingBreak: boolean;
  wind: boolean;
  detail: boolean;
  ao: false | { scale: number; samples: number; radius: number; amount: number; temporal?: boolean };
  ssgi: false | { scale?: number; slices?: number; steps?: number; intensity?: number; aoIntensity?: number; radius?: number; denoise?: boolean };
  vxgi?: false | { resolution?: number; coneCount?: number; coneAngle?: number; intensity?: number; aoIntensity?: number; bounces?: number };
  ssr: false | { scale?: number; quality?: number; maxDistance?: number; thickness?: number; stochastic?: boolean; binaryRefine?: boolean; reflectNonMetals?: boolean; denoise?: boolean };
  godrays: false | { mode?: 'screen' | 'shadow'; strength?: number; steps?: number; density?: number };
  bloom: boolean;
  lensflare: false | { threshold?: number; ghostSamples?: number; ghostSpacing?: number; ghostAttenuationFactor?: number; downSampleRatio?: number };
  dof: false | { focusDistance?: number; focalLength?: number; bokehScale?: number };
  chromaticAberration: false | { strength?: number; scale?: number };
  aa: 'none' | 'fxaa' | 'smaa' | 'traa' | 'taau';
  msaa: boolean;
  reflect: false | { scale: number };
  skySpecular: boolean;
  shadowMap: number;
  shadowReach: number;
  cascades?: number;
  shadowSplit?: number;
  shadowFar?: number;
  contact: false | { scale: number; quality: number };
  fog: boolean;
  dust: number;
  clouds: boolean;
  probes: [number, number, number];
  lampLights: Record<string, number>;
  grain: boolean;
  motionBlur: boolean;
}

export const QUALITY_PRESETS: Record<'low' | 'medium' | 'high' | 'ultra', QualityPreset>;
export const SETTINGS: Array<{ key: string; group: string; label: string; options: Array<[string, Partial<QualityPreset>]> }>;
export function optionId(label: string): string;
export function withSettings(preset: QualityPreset, query?: URLSearchParams | null, settings?: typeof SETTINGS): { quality: QualityPreset; changed: string[] };
export function currentOption(setting: (typeof SETTINGS)[number], quality: Partial<QualityPreset>): string | null;

export const UPSCALE: { sharpness: number };
export const mip: LightingContext['mip'];
export function upscaleSettings(quality?: Partial<QualityPreset>, query?: URLSearchParams | null): { scale: number; sharpness: number; fsr: boolean; mipBias: number };
/** With `ledger`, the `renderer.contextNode` write goes through it (reverted by a rig's setEnabled(false)). */
export function applyMipBias(renderer: THREE.WebGPURenderer, scale: number, options?: { context?: LightingContext; ledger?: Ledger | null }): void;

export const WIND: { toward: [number, number]; gustEvery: number; gustSpeed: number; calm: number; ripple: number };
export const windUniforms: LightingContext['wind'];
export function setWind(options?: {
  toward?: [number, number] | { x: number; y?: number; z?: number } | null;
  direction?: number | [number, number] | { x: number; y?: number; z?: number } | null;
  angle?: number | null;
  strength?: number | null;
  gust?: number | null;
  context?: LightingContext;
}): void;
export function windDirection(context?: LightingContext): any;
export function gustAt(xz: any, config?: typeof WIND, context?: LightingContext): any;
export function windPush(xz: any, amount: number, config?: typeof WIND, context?: LightingContext): any;
export function setInstanceWind(geometry: THREE.BufferGeometry, places: Array<{ at: [number, number, number]; rot?: number }>): THREE.BufferGeometry;
export function instanceXZ(): any;
export function toInstance(world: any): any;

export const STILL: { at: number; weather: string; fade: number };
export function createStill(queryOrEnabled: boolean | URLSearchParams | null, options?: { at?: number }): boolean;

export const probeTint: UniformNode<THREE.Color>;
export function installProbeTintPatch(tintUniform?: UniformNode<THREE.Color>): boolean;
export function setProbeTint(rgb: [number, number, number], level: number, options?: { context?: LightingContext }): void;

export function createProbeGrid(options?: { size?: [number, number, number]; resolution?: [number, number, number]; center?: [number, number, number]; priority?: number; renderer?: THREE.WebGPURenderer | null; context?: LightingContext }): any;
export function createProbeManager(options: { grids: any[]; renderer: THREE.WebGPURenderer; scene: THREE.Scene; sky?: any; getHidden?: () => THREE.Object3D[]; config?: any; context?: LightingContext }): {
  grids: any[];
  step(count?: number): boolean;
  reset(): void;
  readonly done: boolean;
  readonly failed: boolean;
  readonly progress: number;
};
export interface ReflectionProbe {
  id: string;
  priority: number;
  blendDistance: number;
  weight: number;
  cubeCamera: THREE.CubeCamera;
  renderTarget: THREE.CubeRenderTarget;
  readonly texture: THREE.Texture;
  readonly pmremTexture: THREE.Texture | null;
  boxMin: THREE.Vector3;
  boxMax: THREE.Vector3;
  capture(renderer: THREE.WebGPURenderer, scene: THREE.Scene, options?: { hidden?: THREE.Object3D[] }): THREE.Texture;
  boxProjectedDirection: any;
  sampleReflection(roughnessNode?: any): any;
  dispose(): void;
}
export function createReflectionProbe(options?: {
  id?: string;
  position?: [number, number, number];
  boxMin?: [number, number, number];
  boxMax?: [number, number, number];
  size?: number;
  near?: number;
  far?: number;
  priority?: number;
  blendDistance?: number;
  weight?: number;
  pmrem?: boolean;
}): ReflectionProbe;
export function createReflectionProbeManager(options?: { probes?: ReflectionProbe[] }): {
  probes: ReflectionProbe[];
  add(probe: ReflectionProbe): void;
  remove(idOrProbe: string | ReflectionProbe): void;
  selectAt(position: { x: number; y: number; z: number }): {
    primary: ReflectionProbe | null;
    secondary: ReflectionProbe | null;
    primaryWeight: number;
    secondaryWeight: number;
    fallbackWeight: number;
  };
  captureAll(renderer: THREE.WebGPURenderer, scene: THREE.Scene, options?: { hidden?: THREE.Object3D[] }): void;
  dispose(): void;
};

export function createWarmup(scene: THREE.Scene, options?: { frames?: number }): {
  readonly frames: number;
  readonly count: number;
  readonly done: boolean;
  readonly tracked: number;
  step(): boolean;
  finish(): void;
};
export function prewarmPipelines(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, options?: {
  computeNodes?: any[];
  onProgress?: ((...args: any[]) => void) | null;
}): Promise<{ renderCompiled: boolean; computeCompiled: number; elapsedMs: number }>;

export function loadEnvironment(renderer: THREE.WebGPURenderer, url: string, options?: { format?: string | null }): Promise<{ texture: THREE.Texture; source: THREE.Texture; dispose(): void }>;
export interface LightingZone {
  id: string;
  isGlobal?: boolean;
  box?: [number, number, number, number, number, number] | THREE.Box3;
  sphere?: [number, number, number, number] | THREE.Sphere;
  fade?: number;
  blendDistance?: number;
  falloffMode?: 'smoothstep' | 'linear' | 'exponential';
  priority?: number;
  weight?: number;
  enabled?: boolean;
  exposure?: number;
  fogDensityScale?: number;
  ambientScale?: number;
  envIntensity?: number;
  bloomGain?: number;
  grade?: string | null;
  liveGrade?: Partial<Record<'temperature' | 'tint' | 'contrast' | 'saturation' | 'vibrance' | 'lift' | 'gamma' | 'gain', number> & { shadowsTint: string; highlightsTint: string }>;
}
export function createLightingVolumes(options?: { zones?: LightingZone[]; defaults?: Partial<LightingZone> }): {
  zones: LightingZone[];
  add(zone: LightingZone): void;
  remove(id: string): void;
  setWeight(id: string, weight: number): void;
  setEnabled(id: string, on: boolean): void;
  sample(position: { x: number; y: number; z: number }, targetStack?: Record<string, any> | null): {
    exposure: number;
    fogDensityScale: number;
    ambientScale: number;
    envIntensity: number;
    bloomGain: number;
    grade: string | null;
    liveGrade: Record<string, any> | null;
    active: Array<{ id: string; weight: number }>;
  };
};

export function initAreaLights(): boolean;
export function createAreaLight(scene: THREE.Scene, options?: {
  colour?: THREE.ColorRepresentation;
  intensity?: number;
  width?: number;
  height?: number;
  position?: [number, number, number];
  lookAt?: [number, number, number];
  panel?: boolean;
  panelGlow?: number;
}): { light: THREE.RectAreaLight; panel: THREE.Mesh | null; setIntensity(v: number): void; setColour(c: THREE.ColorRepresentation): void; dispose(): void };
export function makeSpotCookieTexture(options?: { kind?: 'grate' | 'slats' | 'window' | 'soft'; size?: number }): THREE.DataTexture;
export function createSpotLightPool(scene: THREE.Scene, options?: { count?: number; shadowCount?: number; shadowMapSize?: number; shadowBias?: number; shadowNormalBias?: number }): THREE.SpotLight[];
export function createSpotLightController(options: { pool: THREE.SpotLight[]; sources: any[]; fade?: number; context?: LightingContext }): { update(camera: THREE.Camera, dt?: number, shareOverride?: number | null): void };

export const VOLUMETRICS: any;
export function createGodraysEffect(options: { colourNode: any; depthNode: any; camera: THREE.Camera; light: THREE.Light; colour?: THREE.ColorRepresentation | null; config?: any; resolutionScale?: number }): any;
export function createScreenSpaceGodrays(options: { depthNode: any; config?: any }): any;
/** Seamless tiling 3D fractal noise (one byte per voxel, 0.5 = neutral) used by fog volumes. */
export function makeNoiseTexture3D(size?: number): THREE.Data3DTexture;
export function createVolumetricFogVolume(options?: { size?: [number, number, number]; position?: [number, number, number]; colour?: THREE.ColorRepresentation; config?: any; lightsNode?: any; wind?: typeof WIND; noise?: THREE.Data3DTexture | null; context?: LightingContext }): { mesh: THREE.Mesh; material: any; density: UniformNode<number>; setDepthNode(depthNode: any): void; dispose(): void };
export function createVolumetricPass(options: { volumetricScene: THREE.Scene; sceneDepthNode: any; camera: THREE.Camera; renderScale?: number; resolutionScale?: number; blurSigma?: number; intensity?: number }): { volPass: any; node: any; intensity: UniformNode<number> };
export function createVolumetricLightBeam(scene: THREE.Scene | null, options?: {
  colour?: THREE.ColorRepresentation;
  length?: number;
  topRadius?: number;
  bottomRadius?: number;
  opacity?: number;
  fresnelPower?: number;
  attenuationPower?: number;
  noiseScale?: number;
  noiseSpeed?: number;
  noiseAmount?: number;
  position?: [number, number, number];
  target?: [number, number, number];
  radialSegments?: number;
  noise?: THREE.Data3DTexture | null;
}): {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicNodeMaterial;
  colour: UniformNode<THREE.Color>;
  opacity: UniformNode<number>;
  aimAt(from: [number, number, number], to: [number, number, number]): void;
  attachTo(spotLight: THREE.SpotLight): void;
  dispose(): void;
};
export function createFroxelVolumetricFog(renderer: THREE.WebGPURenderer, config?: Partial<typeof VOLUMETRICS.froxel>): {
  supported: boolean;
  config: any;
  textures?: Record<string, any>;
  computeNodes: any[];
  uniforms: Record<string, UniformNode>;
  setLocalVolume(slot: number, options?: { position?: [number, number, number]; radius?: number; density?: number }): void;
  update(renderer: THREE.WebGPURenderer, camera: THREE.Camera, options?: { sunDir?: THREE.Vector3 | null; sunColor?: THREE.Color | null; ambientColor?: THREE.Color | null; cut?: boolean }): void;
  sampleNode(depthNode: any): { scatter: any; transmittance: any };
  applyTo(colourNode: any, depthNode: any): any;
  dispose(): void;
};

export const LIVE_GRADE_DEFAULTS: Record<string, any>;
export const EXPOSURE_METER_DEFAULTS: Record<string, number>;
export function createColorGradeUniforms(overrides?: Partial<typeof LIVE_GRADE_DEFAULTS>): LiveGradeUniforms;
export function applyLiveColorGrade(rgbNode: any, uniforms: LiveGradeUniforms): any;
export function parseCubeLUT(text: string): { title: string; size: number; domainMin: THREE.Vector3; domainMax: THREE.Vector3; texture3D: THREE.Data3DTexture };
export function loadCubeLUT(url: string): Promise<{ title: string; size: number; domainMin: THREE.Vector3; domainMax: THREE.Vector3; texture3D: THREE.Data3DTexture }>;
export function createAutoExposure(options?: { enabled?: boolean; minGain?: number; maxGain?: number; targetLuma?: number; speedUp?: number; speedDown?: number }): {
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  readonly gain: number;
  reset(): void;
  update(dt: number, options?: { estimatedLuminance?: number }): number;
};
export interface SceneExposureMeter {
  node: any;
  readonly supported: boolean;
  readonly computeNodes: any[];
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  readonly centerWeight: number;
  setCenterWeight(v: number): void;
  readonly minGain: number;
  readonly maxGain: number;
  setLimits(minGain: number, maxGain: number): void;
  readonly targetLuma: number;
  setTargetLuma(v: number): void;
  readonly speedUp: number;
  readonly speedDown: number;
  setAdaptationSpeeds(up?: number, down?: number): void;
  setPercentiles(low: number, high: number): void;
  readonly skyWeight: number;
  setSkyWeight(weight: number, fadeStart?: number | null, fadeEnd?: number | null): void;
  readonly highlightHeadroom: number;
  setHighlightHeadroom(stops: number): void;
  notifyCut(): void;
  reset(): void;
  step(dt?: number): void;
  readbackAsync(): Promise<{ gain: number; targetGain: number; meanLuma: number; frame: number }>;
  dispose(): void;
}
export function createSceneExposureMeter(inputNode: any, renderer: THREE.WebGPURenderer, options?: Partial<typeof EXPOSURE_METER_DEFAULTS> & { enabled?: boolean; depthNode?: any; camera?: THREE.Camera | null }): SceneExposureMeter;

export const PASS_BUCKETS: Array<'shadow' | 'prepass' | 'scene' | 'ao' | 'gi' | 'reflections' | 'volumetrics' | 'post' | 'compute'>;
export const LIGHTING_BUDGET_DEFAULTS: Record<string, any>;
export function percentile(values: number[], p: number): number;
export function createGPUProfiler(renderer: THREE.WebGPURenderer, options?: { historySize?: number; ledger?: Ledger | null }): {
  readonly supported: boolean;
  readonly samples: number;
  readonly lastGpuMs: number;
  readonly lastCpuMs: number;
  readonly passes: Record<string, number>;
  readonly lastPasses: Record<string, number>;
  recordCpuFrame(cpuMs: number): void;
  recordManualSample(sample: { gpuMs?: number | null; cpuMs?: number | null; passes?: Record<string, number> | null }): void;
  resolveAsync(): Promise<number>;
  tick(): void;
  stats(): Record<string, any>;
  reset(): void;
  dispose(): void;
};
export function createLightingBudget(options?: {
  post?: any;
  renderer?: THREE.WebGPURenderer | null;
  profiler?: ReturnType<typeof createGPUProfiler> | null;
  budgetMs?: number;
  minScale?: number;
  maxScale?: number;
  stepDown?: number;
  stepUp?: number;
  windowSize?: number;
  cooldownMs?: number;
  highWaterRatio?: number;
  lowWaterRatio?: number;
  fallbackToCpu?: boolean;
  enabled?: boolean;
  onAdjust?: ((event: any) => void) | null;
  context?: LightingContext;
  ledger?: Ledger | null;
}): {
  profiler: ReturnType<typeof createGPUProfiler> | null;
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  readonly budgetMs: number;
  setBudgetMs(ms: number): void;
  readonly scale: number;
  readonly scales: { renderScale: number; volumetrics: number; gi: number; reflections: number; ao: number };
  readonly adjustments: number;
  prewarm(scene: THREE.Scene, camera: THREE.Camera, options?: { computeNodes?: any[]; onProgress?: ((...args: any[]) => void) | null }): Promise<{ renderCompiled: boolean; computeCompiled: number; elapsedMs: number }>;
  sample(sample?: { cpuMs?: number; gpuMs?: number | null; nowMs?: number }): { renderScale: number; volumetrics: number; gi: number; reflections: number; ao: number };
  report(meta?: { sceneId?: string | null; preset?: string | null; quality?: any }): Record<string, any>;
  dispose(): void;
};

export const ATMOSPHERE: any;
export const DEFAULT_LIGHT: any;
export const PROBES: { cubemapSize: number; near: number; far: number; atLightmapLevel: boolean };
export const SUN_SHADOW: { margin: number; bias: number; normalBias: number; radius: number };
export const PHYSICAL_SKY_DEFAULTS: Record<string, any>;
export const PHYSICAL_SUN_DEFAULTS: {
  solarLux: number;
  solarKelvin: number;
  skyKelvin: number;
  wavelengths: [number, number, number];
  turbidity: number;
  angstrom: number;
  ozone: number;
  ozoneAbsorption: [number, number, number];
  referenceElevation: number;
};
export const SANDSTORM_DEFAULTS: {
  color: string;
  sunPale: string;
  sunDim: number;
  sunPaleMix: number;
  fogBoost: number;
  fogMax: number;
  mieBoost: number;
};
export function kelvinToLinear(kelvin: number, target?: THREE.Color): THREE.Color;
export function clearSkyIlluminance(elevationDeg: number): number;
export function sunlightAtElevation(elevationDeg: number, options?: Partial<typeof PHYSICAL_SUN_DEFAULTS> & { color?: THREE.Color }): {
  illuminance: number;
  normalized: number;
  airMass: number;
  color: THREE.Color;
};
export function createSky(scene: THREE.Scene, renderer: THREE.WebGPURenderer, lightInput?: any, quality?: Partial<QualityPreset>, options?: {
  atmosphere?: any; shadowConfig?: any; wind?: typeof WIND; context?: LightingContext; worldScale?: number;
  model?: 'stylized' | 'physical';
  physicalSky?: Partial<typeof PHYSICAL_SKY_DEFAULTS> | null;
  /** null: the kit's own sun; a DirectionalLight: drive that light instead; false: a sun never added to the scene, castShadow false. */
  sun?: THREE.DirectionalLight | false | null;
  /** Records every write on a passed-in `sun`. */
  ledger?: Ledger | null;
}): Sky;
export interface Sky {
  /**
   * Twilight: while the moon is the light, `amount` (0 to 1) adds the sky as the sun at `toward` still lights it
   * from below the horizon, and `night` (0 to 1) is how much of the night sky is there yet. The day cycle
   * (createDaylight) calls it every hour change; `DAY.twilight: false` turns it off. (dir, 0, 1) is no twilight.
   */
  setTwilight(toward: THREE.Vector3 | null, amount?: number, night?: number): void;
  /** Scales the sun intensity (now and in every setLight) and `uniforms.gain` by `k`; never compounds. */
  setExposureScale(k: number): void;
  /** The scale last passed to setExposureScale (1 by default). */
  readonly exposureScale: number;
  /** Drives the 0..1 sandstorm atmospheric state (fog thickening & tan shift, sky desaturation, pale dimmed sun). */
  setSandstorm(amount: number, options?: { color?: THREE.ColorRepresentation | null; refreshEnv?: boolean }): void;
  /** Current 0..1 sandstorm amount. */
  readonly sandstorm: number;
  /** Centres the sun's shadow on `target` and the dome and starfield on `eye` (default `target`; pass the camera's world position so the dome fits inside camera.far). */
  follow(target: THREE.Vector3, eye?: THREE.Vector3): void;
  [key: string]: any;
}
export function createDust(scene: THREE.Scene, quality: Partial<QualityPreset>, sky: any, options?: { atmosphere?: any; context?: LightingContext; worldScale?: number }): THREE.Group & { drift: UniformNode<THREE.Vector3>; update(dt?: number): void; dispose(): void };

export const STARFIELD_DEFAULTS: {
  count: number;
  mode: 'dome' | 'frustum';
  starDistance: { min: number; max: number };
  fov: number;
  cameraDistance: number;
  minSize: number;
  maxSize: number;
  brightness: number;
  twinkle: number;
  galacticTilt: number;
  galacticShare: number;
  seed: number;
};
export interface ProceduralStar {
  x: number;
  y: number;
  z: number;
  distance: number;
  depthFactor: number;
  luminosity: number;
  size: number;
  color: [number, number, number];
  heroSpike: number;
  twinklePhase: number;
  twinkleSpeed: number;
}
export function generateStar(options?: Partial<typeof STARFIELD_DEFAULTS> & { rng?: () => number }): ProceduralStar;
export function generateStarCatalog(options?: Partial<typeof STARFIELD_DEFAULTS> & { rng?: () => number }): ProceduralStar[];
export function createStarfield(scene: THREE.Scene | null, options?: Partial<typeof STARFIELD_DEFAULTS> & {
  visibilityUniform?: UniformNode<number> | null;
  spinUniform?: UniformNode<number> | null;
  pole?: THREE.Vector3;
}): {
  sprite: THREE.Sprite;
  material: THREE.SpriteNodeMaterial;
  catalog: ProceduralStar[];
  count: number;
  uniforms: { visibility: UniformNode<number>; spin: UniformNode<number>; brightness: UniformNode<number>; twinkle: UniformNode<number>; origin: UniformNode<THREE.Vector3> };
  follow(target: THREE.Vector3): void;
  dispose(): void;
};

export const DAY: any;
export function sunAt(hour: number, tilt: number, out?: THREE.Vector3, config?: any): THREE.Vector3;
export function tiltFor(toward: [number, number, number]): number;
export function keysAt(hour: number, keys?: any[]): [any, any, number];
export function createDaylight(options: {
  sky: any;
  renderer: THREE.WebGPURenderer;
  probes?: any[];
  sunToward?: [number, number, number];
  sunIntensity?: number;
  sunModel?: 'keys' | 'physical' | 'auto';
  physicalSun?: (Partial<typeof PHYSICAL_SUN_DEFAULTS> & { moonFloor?: number }) | null;
  hour?: number | null;
  minutes?: number | null;
  query?: URLSearchParams | null;
  still?: boolean;
  config?: any;
  bloomStrength?: number;
  gradeNames?: string[];
  context?: LightingContext;
  /** Where exposure is read (as the base) and written each apply. Default: `renderer`. */
  exposureTarget?: { toneMappingExposure: number };
}): {
  readonly hour: number;
  setHour(h: number, options?: { refreshEnv?: boolean }): void;
  setRate(minutesPerDay: number): void;
  setExposure(gain: number): void;
  readonly exposure: number;
  /** Eye-adaptation gain multiplied with the hour and manual gains. Safe to call every frame. */
  setAdaptation(gain: number): void;
  readonly adaptation: number;
  setGradeOverride(name: string | null): void;
  readonly gradeOverride: string | null;
  setSunModel(mode: 'keys' | 'physical' | 'auto'): void;
  readonly sunModel: 'keys' | 'physical' | 'auto';
  apply(): void;
  update(dt: number): void;
};

export const WEATHER: any;
export function createWeather(options: { sky: any; query?: URLSearchParams | null; hold?: string | null; config?: any; rng?: () => number }): {
  readonly name: string;
  kinds: string[];
  set(name: string, options?: { refreshEnv?: boolean }): void;
  update(hour: number): void;
};

export const STORM_DEFAULTS: Record<string, number>;
export function createStormSystem(scene: THREE.Scene, options?: {
  sky?: any;
  rainCount?: number;
  boxSpan?: number;
  boxHeight?: number;
  fallSpeed?: number;
  wetTarget?: number;
  enabled?: boolean;
  context?: LightingContext;
}): {
  group: THREE.Group;
  rainMesh: THREE.InstancedMesh;
  lightningLight: THREE.DirectionalLight;
  readonly enabled: boolean;
  readonly intensity: number;
  readonly wetness: number;
  readonly flash: number;
  setEnabled(on: boolean): void;
  triggerLightning(): void;
  update(dt?: number): void;
  dispose(): void;
};

export function createTourController(options: {
  camera: THREE.Camera;
  controls: any;
  cameras: Record<string, { pos: [number, number, number]; target: [number, number, number] }>;
  daylight?: any;
  segmentSeconds?: number;
  sweepDaylight?: boolean;
  hoursPerSecond?: number;
  onStateChange?: (active: boolean) => void;
}): { readonly active: boolean; start(): boolean; stop(): boolean; toggle(): boolean; update(dt?: number): void };

export function createSunScrubber(options: {
  domElement: HTMLElement;
  daylight: any;
  controls?: any;
  hoursPerWidth?: number;
  onScrub?: (hour: number, done?: boolean) => void;
}): { readonly dragging: boolean; dispose(): void };

export function createFlashlight(scene: THREE.Scene, options?: {
  colour?: THREE.ColorRepresentation;
  intensity?: number;
  distance?: number;
  angle?: number;
  penumbra?: number;
  decay?: number;
  castShadow?: boolean;
  shadowMapSize?: number;
  enabled?: boolean;
}): {
  light: THREE.SpotLight;
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  toggle(): boolean;
  update(camera: THREE.Camera, dt?: number): void;
  dispose(): void;
};

export function captureScreenshot(renderer: THREE.WebGPURenderer, filename?: string): boolean;

export const POST: any;
export const hourly: LightingContext['hourly'];
export const GRADE_NAMES: string[];
export function makeGradeLUT(grade: any, size?: number): THREE.Data3DTexture;
export function makeIdentityLUT(size?: number): THREE.Data3DTexture;
export function displayOf(colour: any, gradeAmount?: any, options?: { config?: any; customLut?: any; context?: LightingContext }): any;
export interface WorldVelocity {
  still: any;
  moving(step: any): any;
  sky(dir: any): any;
  zero: any;
  select: any;
  seen: UniformNode<THREE.Matrix4>;
  seenBefore: UniformNode<THREE.Matrix4>;
  update(camera: THREE.Camera): void;
  reset(): void;
}
export function createWorldVelocity(): WorldVelocity;
export function createPost(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, quality?: Partial<QualityPreset>, options?: {
  tone?: 'aces' | 'agx' | 'neutral';
  occlusion?: THREE.Scene | null;
  contactDepth?: 'auto' | 'prepass' | 'scene';
  volumetricScene?: THREE.Scene | null;
  froxelFog?: any;
  sun?: THREE.DirectionalLight | null;
  sky?: any;
  godraysLight?: THREE.Light | null;
  upscale?: { scale: number; sharpness?: number; fsr?: boolean };
  mirror?: any;
  config?: any;
  /** Records the renderer's tone mapping and exposure before overwriting them. */
  ledger?: Ledger | null;
  context?: LightingContext;
}): {
  /** The sun that contact shadows and shadow god rays were built for. */
  sun: THREE.DirectionalLight | null;
  /** The custom LUT slot: the installed `.cube` texture (or null) and its size. */
  customLut: PostCustomLut;
  pipeline: any;
  scenePass: any;
  gradeAmount: UniformNode<number>;
  sharpness: UniformNode<number>;
  upscale: any;
  liveGrade: LiveGradeUniforms;
  volumetricFog: any;
  froxelFog: any;
  godrays: any;
  dof: { focusDistance: UniformNode<number>; focalLength: UniformNode<number>; bokehScale: UniformNode<number> } | null;
  chromaticAberration: UniformNode<number> | null;
  ssgi: any;
  vxgi: any;
  /** Live strength of the VXGI bounce (starts at `quality.vxgi.intensity`, default 1); null when VXGI is off. */
  vxgiIntensity: UniformNode<number> | null;
  ssr: any;
  /** The ray tracer whose terms are in the scene pass, or null. */
  readonly raytracing: any | null;
  /** AO and sun-shadow terms multiplied into the scene pass by one context node (GTAO then ray-traced; contact then ray-traced). */
  lightingTerms: { ao: any[]; shadow: any[] };
  /** Adds a `createRayTracedLighting` controller's AO and shadow terms to the scene pass, or removes them with `null`. Idempotent. */
  setRayTracing(tracer: { aoNode(): any; shadowNode(): any } | null): void;
  /** GTAO pass, or null when AO is off or SSGI supplies occlusion instead. */
  ao: any | null;
  /** Screen-space contact shadow (`SSSNode`) pass (prepass or scene-depth fallback), or null when off. */
  contact: any | null;
  /** Depth/normal prepass feeding GTAO and contact shadows, or null when neither runs. */
  prePass: any | null;
  /** World-space motion vector helper (non-null when TRAA/TAAU/motionBlur is active) for static/clipmap meshes. */
  worldVelocity: WorldVelocity | null;
  /** Active TRAA pass when `quality.aa === 'traa'`, else null. */
  traa: any | null;
  /** Bloom pass when `quality.bloom` is enabled, else null. */
  bloom: any | null;
  setCustomLUT(lutTexture: THREE.Data3DTexture | null, size?: number): void;
  setOverlay(mode: 'none' | 'false-color' | 'clipping'): 'none' | 'false-color' | 'clipping';
  readonly overlay: 'none' | 'false-color' | 'clipping';
  render(): void;
  dispose(): void;
};
export interface PostCustomLut {
  texNode: any;
  size: UniformNode<number>;
  mix: UniformNode<number>;
  activeTexture: THREE.Data3DTexture | null;
  set(lutTexture: THREE.Data3DTexture | null, size?: number): void;
  dispose(): void;
}
/**
 * The scene-colour-only stages of the kit's post: bloom (if `quality.bloom`), tone mapping, hourly and custom
 * LUTs, live grading and vignette, and grain (if `quality.grain`). Use `node` as a RenderPipeline's outputNode
 * with `outputColorTransform = false`; tone mapping comes from `renderer.toneMapping`.
 */
export function createPostNode(colorNode: any, quality?: Partial<QualityPreset>, options?: {
  context?: LightingContext;
  config?: any;
  /** Share one grade amount between several nodes (see createPostGrade). */
  gradeAmount?: UniformNode<number> | null;
  /** Share one custom LUT slot between several nodes (see createPostGrade). */
  customLut?: PostCustomLut | null;
}): {
  node: any;
  gradeAmount: UniformNode<number>;
  setCustomLUT(lutTexture: THREE.Data3DTexture | null, size?: number): void;
  customLut: PostCustomLut;
  /** Frees the identity LUT this call made (none when `customLut` was passed in). */
  dispose(): void;
};
/** Grade uniforms to share between several createPostNode graphs. */
export function createPostGrade(config?: any): {
  gradeAmount: UniformNode<number>;
  customLut: PostCustomLut;
  setCustomLUT(lutTexture: THREE.Data3DTexture | null, size?: number): void;
  dispose(): void;
};

export const REFLECT: any;
export function reflectOutput(): any;
export function reflectBlend(): THREE.BlendMode;
export function groundReflect(options: { pool?: any; wet?: any; relief?: any; config?: any; context?: LightingContext }): any;
export function createReflection(options: any): any;

export const LAMP_LIGHTS: any;
export function createLampPools(scene: THREE.Scene, caps?: Record<string, number>): Record<string, THREE.PointLight[]>;
export function extractEmissiveSources(meshes: THREE.Object3D[], resolveEmissive: (mat: any, mesh: THREE.Mesh) => { colour: THREE.ColorRepresentation; glow: number } | null, options?: any): any[];
export function createLampPoolController(options: { pools: Record<string, THREE.PointLight[]>; sources: Record<string, any[]>; config?: any; context?: LightingContext }): { sources: Record<string, number>; update(camera: THREE.Camera, dt?: number, shareOverride?: number | null): void };

export const SHADOW_ONLY: number;
export function enableShadowLayer(light: THREE.Light): void;
export function solidShadow(material: any): boolean;
export function mergeStillDepth(root: THREE.Object3D, meshes: THREE.Object3D[]): { merged: number; proxies: THREE.Mesh[] };
export function mirrorInstances(root: THREE.Object3D, meshes: THREE.InstancedMesh[]): { sync(): void };
export function mergeInstanceShadows(root: THREE.Object3D, entries: any[], sun?: THREE.Light): { merged: number; proxies: THREE.Mesh[]; triangles: number };
export function mergeStillShadows(root: THREE.Object3D, meshes: THREE.Object3D[], sun?: THREE.Light | null, options?: { ledger?: Ledger | null }): { merged: number; proxies: THREE.Mesh[]; triangles: number; casters: THREE.Mesh[] };
export const CONTACT: { max: number; strength: number; softness: number; lift: number; fadeHeight: number };
export function createContactShadows(scene: THREE.Scene, config?: Partial<typeof CONTACT>, options?: { worldScale?: number }): any;
export function createStaticBundle(meshes?: THREE.Object3D[], options?: { name?: string; staticMode?: boolean }): {
  bundle: THREE.Group;
  readonly isBundleGroup: boolean;
  readonly count: number;
  add(...objects: THREE.Object3D[]): void;
  markDirty(): void;
  dispose(): void;
};
export function steadyShadow(light: THREE.Light | null | undefined, texels?: 3 | 5): boolean;

export function createAudit(options: any): () => Record<string, any>;
export const CONTROLS: any;
export function createControls(options: any): { panel: HTMLElement; toggle(show?: boolean): void; syncHour(): void; setPathTracingChecked(on: boolean): void; dispose(): void };

export const TRACE: {
  bounces: number;
  samples: number;
  sky: [number, number];
  random: 'sobol' | 'blue-dither';
  transmissiveBackground: 'environment' | 'overlay';
  denoise: boolean;
  wipe: number;
};
export function renderSkyEquirect(renderer: THREE.WebGPURenderer, sky: any, size?: [number, number]): Promise<THREE.DataTexture>;
export function createPathTraced(options: any): Promise<any>;

// Look Presets & Themes
export const LOOK_PRESET_VERSION: number;
export interface LookPreset {
  version: 1;
  name?: string;
  description?: string;
  hour?: number;
  weather?: 'haze' | 'light' | 'clear' | 'blue';
  wind?: number;
  windDirection?: number;
  fog?: { scale?: number; noise?: number; volumetricIntensity?: number };
  exposure?: number;
  bloomGain?: number;
  gradeIntensity?: number;
  gradeOverride?: 'day' | 'dusk' | 'night' | null;
  liveGrade?: Partial<Record<'temperature' | 'tint' | 'contrast' | 'saturation' | 'vibrance' | 'lift' | 'gamma' | 'gain', number>>;
}
export const LOOK_THEMES: Record<string, LookPreset>;
export const LOOK_THEME_IDS: string[];
export function validateLookPreset(preset: unknown): { valid: boolean; errors: string[] };
export function serializeLook(options?: { name?: string; description?: string; daylight?: any; weather?: any; sky?: any; post?: any; context?: LightingContext }): LookPreset;
export function applyLookPreset(presetOrId: string | LookPreset, targets?: { daylight?: any; weather?: any; sky?: any; post?: any; onWindChange?: (v: number) => void; context?: LightingContext }): LookPreset;
export function encodeLookToParam(preset: LookPreset): string;
export function decodeLookFromParam(param: string | null | undefined): LookPreset | null;

// Photometric Units, Camera EV100, Pre-Exposure, IES LM-63, Clustered & Dynamic Lighting
export const IES_PROFILES: string[];
export const PROJECTION_PATTERNS: string[];
export const PHOTOMETRIC_REFS: Record<string, number>;
export function ev100FromCamera(options?: { aperture?: number; shutter?: number; iso?: number }): number;
export function exposureFromEV100(ev100: number): number;
export function ev100FromExposure(exposure: number): number;
export function illuminanceFromEV100(ev100: number): number;
export function lumensToCandela(lumens: number): number;
export function candelaToLumens(candela: number): number;
export function createPreExposure(options?: { mode?: 'physical' | 'artistic'; ev100?: number; fp16Ceiling?: number }): {
  readonly mode: 'physical' | 'artistic';
  setMode(next: 'physical' | 'artistic'): void;
  readonly ev100: number;
  readonly preExposure: number;
  readonly previousPreExposure: number;
  readonly residualExposure: number;
  readonly wasCut: boolean;
  setEV100(nextEV: number, options?: { cut?: boolean }): number;
  setCamera(options?: { aperture?: number; shutter?: number; iso?: number; cut?: boolean }): number;
  scaleIntensity(physicalValue: number): number;
  shiftAdaptedEV(adaptedEV: number, rescaleFactor: number): number;
  acknowledgeCut(): void;
};
export function parseIESLM63(text: string, options?: { verticalSamples?: number; horizontalSamples?: number; type?: THREE.TextureDataType }): {
  metadata: Record<string, any>;
  symmetry: 'axial' | 'quadrant' | 'bilateral' | 'asymmetric';
  maxCandela: number;
  verticalAngles: number[];
  horizontalAngles: number[];
  texture1D: THREE.DataTexture;
  texture2D: THREE.DataTexture;
  sample(vDeg: number, hDeg: number): number;
  dispose(): void;
};
export function parseIESProfile(text: string, options?: { type?: THREE.TextureDataType }): THREE.DataTexture;
export function loadIESProfile(url: string, options?: { type?: THREE.TextureDataType }): Promise<THREE.DataTexture>;
export function makeProceduralIESTexture(profile?: 'sconce' | 'downlight' | 'gallery' | 'streetlamp'): THREE.DataTexture;
export function createIESSpotLight(scene: THREE.Scene, options?: any): { light: any; setIntensity(v: number): void; setColour(c: THREE.ColorRepresentation): void; setProfile(p: string | THREE.Texture): void; dispose(): void };
export function makeProjectionTexture(options?: { kind?: 'stained-glass' | 'caustics' | 'blinds'; size?: number }): THREE.DataTexture;
export function createProjectorLight(scene: THREE.Scene, options?: any): { light: any; readonly texture: THREE.Texture | null; setIntensity(v: number): void; setColour(c: THREE.ColorRepresentation): void; setPattern(p: string | THREE.Texture): void; dispose(): void };
export function enableClusteredLighting(renderer: THREE.WebGPURenderer, options?: { maxLights?: number; tileSize?: number; zSlices?: number; maxLightsPerCluster?: number }): any;
export function enableDynamicLighting(renderer: THREE.WebGPURenderer): any;

// Adaptive Resolution Auto-Scaler
export const AUTOSCALER_DEFAULTS: Record<string, number>;
export function createAutoScaler(options?: {
  post?: any;
  renderer?: THREE.WebGPURenderer | null;
  initialScale?: number | null;
  targetFps?: number;
  minScale?: number;
  maxScale?: number;
  stepDown?: number;
  stepUp?: number;
  windowSize?: number;
  cooldownMs?: number;
  enabled?: boolean;
  onScaleChange?: (scale: number) => void;
  context?: LightingContext;
  /** Routes the mip-bias write to `renderer.contextNode` through this ledger. */
  ledger?: Ledger | null;
}): {
  readonly enabled: boolean;
  readonly scale: number;
  readonly targetFps: number;
  readonly adjustments: number;
  setEnabled(on: boolean): void;
  setTargetFps(fps: number): void;
  setScale(scale: number): boolean;
  sample(dtMs: number, nowMs?: number): number;
  stats(): { enabled: boolean; scale: number; targetFps: number; avgMs: number; adjustments: number };
};

// Real-Time Hybrid BVH Ray Tracing & GPU LightMapper
export const RAYTRACING_DEFAULTS: Record<string, number>;
export function collectTraceableMeshes(root: THREE.Object3D, options?: { skip?: Set<string>; filter?: (obj: THREE.Object3D) => boolean }): THREE.Mesh[];
export function createRayTracedLighting(scene: THREE.Scene, options?: any): Promise<{
  bvhData: any;
  meshes: THREE.Mesh[];
  uniforms: Record<string, UniformNode>;
  shadowNode(worldPos?: any, worldNormal?: any): any;
  aoNode(worldPos?: any, worldNormal?: any): any;
  /** Standalone context. To combine with GTAO and contact shadows use `createPost({ raytracing })` or `post.setRayTracing()`. */
  createContextNode(options?: { sun?: THREE.Light | null }): any;
  setShadowEnabled(on: boolean): void;
  setAOEnabled(on: boolean): void;
  setShadowSoftness(rad: number): void;
  setAORadius(r: number): void;
  update(sunDir?: THREE.Vector3, frameIndex?: number | null): void;
  updateTransforms(): void;
  rebuild(targetScene?: THREE.Scene): void;
  dispose(): void;
}>;

export const LIGHTMAP_DEFAULTS: Record<string, number>;
export function ensureLightmapUVs(meshes: THREE.Mesh[], options?: { padding?: number; force?: boolean }): { packed: number; skipped: number };
export function createGPULightMapper(options: {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  meshes?: THREE.Mesh[] | null;
  size?: number;
  vxgiResolution?: number;
  vxgiBounces?: number;
  coneCount?: number;
  maxSamples?: number;
  directLights?: THREE.Light[];
  irradianceNode?: any;
  lightMapIntensity?: number;
  autoEnsureUV1?: boolean;
  forceUV1?: boolean;
}): any;

// Guardrails, Diagnostics & Debug Views
export const SAMPLER_BUDGET_LIMIT: number;
export const DEBUG_VIEWS: Array<'lit' | 'albedo' | 'normals' | 'metalrough' | 'ao' | 'sampler-heatmap' | 'pbr-validator'>;
export const POST_OVERLAYS: Array<'none' | 'false-color' | 'clipping'>;
export const arriFalseColorNode: any;
export const channelClippingNode: any;
export function inspectMaterials(scene: THREE.Object3D, options?: { maxSamplers?: number; warnAt?: number }): {
  ok: boolean;
  limit: number;
  warnAt: number;
  totalMaterials: number;
  overBudget: number;
  nearBudget: number;
  maxEstimated: number;
  materials: Array<{ name: string; type: string; uuid: string; slots: string[]; customNodeTextures: number; estimatedSamplers: number; status: 'ok' | 'warn' | 'over' }>;
};
export function createDebugViewController(scene: THREE.Scene, options?: { maxSamplers?: number }): {
  modes: typeof DEBUG_VIEWS;
  readonly mode: (typeof DEBUG_VIEWS)[number];
  setMode(mode: (typeof DEBUG_VIEWS)[number]): (typeof DEBUG_VIEWS)[number];
  inspect(options?: any): ReturnType<typeof inspectMaterials>;
  dispose(): void;
};
export function createCalibrationRig(options?: { radius?: number; spacing?: number; offset?: [number, number, number]; visible?: boolean }): {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  readonly visible: boolean;
  setVisible(on: boolean): void;
  attachTo(camera: THREE.Camera): void;
  placeAt(position: [number, number, number]): void;
  dispose(): void;
};

// Turnkey Facade & glTF Auto-Wirer
export function prepareGLTF(gltfOrRoot: any, rig?: any, options?: any): {
  root: THREE.Object3D;
  staticMeshes: THREE.Mesh[];
  glowingMeshes: THREE.Mesh[];
  emissiveSources: any[];
  /** Without a rig: the slots upgraded here. With a rig: empty (call rig.adoptMaterials). */
  upgradedMaterials: MaterialUpgrade[];
  /** Every material slot that looks like glass, water or foliage (before any upgrade). */
  detected: Array<{ mesh: THREE.Object3D; slot: number; material: THREE.Material; kind: MaterialKind }>;
  report: ReturnType<typeof inspectMaterials>;
};
export type MaterialKind = 'glass' | 'water' | 'foliage';
/** `slot` is the material array index, or 0 for a single material. */
export interface MaterialUpgrade { mesh: THREE.Object3D; slot: number; from: THREE.Material; to: THREE.Material; kind: MaterialKind }
export interface MaterialAdoptionSkip { mesh: THREE.Object3D; slot: number; reason: 'sampler budget' | 'no map' }
export interface AdoptMaterialsOptions {
  /** envMap for the upgraded materials (default none: they use scene.environment). */
  env?: THREE.Texture | null;
  /** Light sets for the upgraded materials; `dynamic` becomes their lightsNode. Default none (the scene's lights). */
  lightSets?: { still?: any; dynamic?: any; far?: any };
  context?: any;
  /** Name patterns per kind, tested when no `userData.directedLighting.kind` tag is set. */
  patterns?: Partial<Record<MaterialKind, RegExp>>;
  /** Records every swap and shadow flag so it can be reverted; without one, writes are direct. */
  ledger?: Ledger | null;
  /** Which kinds to upgrade (default all three). */
  kinds?: MaterialKind[];
  /** Initial sun direction for foliage. */
  sunDir?: THREE.Vector3 | null;
  /** False while the rig shows the game's look: writes are recorded and wait for reapply. */
  enabled?: () => boolean;
  /** Scene whose lights and environment the sampler check counts (default: root's top ancestor, so add the model to the scene first). */
  scene?: THREE.Object3D | null;
  /** Meshes to leave alone (rig.adoptMaterials passes rig.owned). */
  owned?: Set<THREE.Object3D> | null;
}
/**
 * Upgrades each glass, water or foliage material slot under `root` (tag `userData.directedLighting.kind`, or
 * `'none'` to opt out; else name patterns) to the kit's material, keeping authored map, normalMap, roughnessMap,
 * metalnessMap, aoMap and emissiveMap unless the kit shader drives that channel. Foliage reads `map` as albedo.
 * A slot whose upgrade is estimated over 16 samplers stays as authored ('sampler budget', with a warning); the
 * estimate counts the scene's lights and environment, so add the model to the scene before calling (or pass
 * `scene`). Materials the kit made (`userData.directedLighting.kitMaterial`) are left alone. A mixed glass and
 * opaque mesh keeps its castShadow, so its glass slot still casts.
 */
export function adoptMaterials(gltfOrRoot: any, options?: AdoptMaterialsOptions): { upgraded: MaterialUpgrade[]; skipped: MaterialAdoptionSkip[] };
export interface Ledger {
  set(target: object, key: string, value: any): void;
  /** Runs `entry.apply()` now; revert and reapply run it in both directions. `forget(target)` drops it. */
  add(entry: { apply(): void; revert(): void; target?: object }): void;
  revert(): void;
  reapply(): void;
  has(target: object, key: string): boolean;
  original(target: object, key: string): any;
  /** Current recorded kit value for `(target, key)`, or undefined. */
  value(target: object, key: string): any;
  /** Drops every record for `target` (or only `key` when given) without restoring it; revert and reapply no longer touch it. */
  forget(target: object, key?: string): void;
  /** Restores every recorded original value (and reverts custom entries) on `target`, then forgets it. */
  restore(target: object): void;
}
export function createLedger(): Ledger;
export interface DirectedLightingRig {
  /** Sets unified wind direction (degrees, radians, or `[x, z]` vector), strength (`>= 0`), and/or gust multiplier (`>= 0`). */
  setWind(options?: {
    toward?: [number, number] | { x: number; y?: number; z?: number } | null;
    direction?: number | [number, number] | { x: number; y?: number; z?: number } | null;
    angle?: number | null;
    strength?: number | null;
    gust?: number | null;
  }): void;
  /** Current unified wind state on this rig's context. */
  readonly wind: { toward: [number, number]; strength: number; gust: number };
  /** Drives the 0..1 sandstorm atmospheric state (fog thickening & tan shift, sky desaturation, pale dimmed sun). */
  setSandstorm(amount: number, options?: { color?: THREE.ColorRepresentation | null; refreshEnv?: boolean }): void;
  /** Current 0..1 sandstorm amount. */
  readonly sandstorm: number;
  /** Records every write to a game-owned object or setting, so it can be reverted and reapplied. */
  ledger: Ledger;
  /** Every object the rig added to the scene; coexist passes such as autoShadows skip these. */
  owned: Set<THREE.Object3D>;
  /** Which game settings were already set and left alone (`scene.environment`, `scene.fogNode`). */
  respected: { environment: boolean; fog: boolean };
  /** Which light daylight drives: the game's own, the kit's, or none (`sun: 'none'`). */
  readonly sunSource: 'game' | 'kit' | 'none';
  /** The game's directional lights the kit does not drive. */
  otherSuns: THREE.DirectionalLight[];
  /** Level roots currently merged into shadow and depth proxies. */
  readonly levels: Array<THREE.Object3D | THREE.Object3D[]>;
  /** Objects that move: never merged, each with a contact-shadow footprint. */
  readonly actors: THREE.Object3D[];
  /** Merges the static meshes under `root` (actors excluded) into one set of shadow and depth proxies; adding it again rebuilds them. */
  addLevel(root: THREE.Object3D | THREE.Object3D[]): void;
  /** Removes and disposes the level's proxies and restores its meshes' `castShadow` and `userData.mergedShadow`. */
  removeLevel(root: THREE.Object3D | THREE.Object3D[]): void;
  /** Marks an object as moving: rebuilds any level it was merged into without it and gives it a contact shadow. */
  addActor(object: THREE.Object3D): void;
  /** Stops treating an object as moving; a level it sits under merges it again. */
  removeActor(object: THREE.Object3D): void;
  /** @deprecated Renamed `addLevel`; warns once. */
  registerStatic(meshes: THREE.Object3D[]): void;
  /** How post-processing works, as passed to `post`. */
  readonly postMode: 'kit' | 'node' | 'none';
  /** The kit's createPost result with post: 'kit' (replaced after a late sun switch), else null. */
  readonly post: ReturnType<typeof createPost> | null;
  /**
   * post: 'node' only (throws otherwise). The kit's bloom, tone mapping, LUT and live grading, vignette and
   * grain over `colorNode`, for your RenderPipeline's outputNode with `outputColorTransform = false`.
   * May be called more than once; every graph shares the same grade uniforms.
   */
  outputNode(colorNode: any): any;
  /** Installs a `.cube` LUT on the kit's grading (its post, or every outputNode graph); null reverts. Throws with post: 'none'. */
  setCustomLUT(lutTexture: THREE.Data3DTexture | null, size?: number): void;
  /** post: 'kit' renders the frame; 'none' (or 'kit' while disabled) calls renderer.render(scene, camera); 'node' throws (render your pipeline). */
  render(): void;
  /** False while setEnabled(false) shows the game's original look. */
  readonly enabled: boolean;
  /**
   * Before/after toggle on the same camera; calling it with the current state does nothing.
   * false: reverts every ledger write, hides every kit-owned object, zeroes kit lights, update() runs no kit
   * system (time of day pauses) and render() calls renderer.render(scene, camera). true: reapplies all of it and
   * the kit's exposure.
   * post: 'node': your pipeline keeps rendering rig.outputNode() graphs, which pass the scene colour through
   * with the game's tone mapping while disabled (swap your outputNode yourself to drop the kit graph entirely).
   */
  setEnabled(on: boolean): void;
  /** The kit's fixed light pools (sizes from the `pools` option, kit-owned) that adopted game lights drive. */
  readonly pools: { point: THREE.PointLight[]; spot: THREE.SpotLight[] };
  /** Every light adoptLights has skipped and not adopted since (a later successful adoption removes its entries). */
  readonly adoptionSkips: LightAdoptionSkip[];
  /**
   * Hands the game's PointLights and SpotLights to the kit's fixed pools, so adding lights never recompiles
   * shaders. Each adopted light reads 0 and its castShadow is turned off (warns once: one-time shader recompile);
   * the pool follows its world position, colour, intensity, distance, visibility and (spots) target, angle,
   * penumbra and map every update, so game animation keeps working. setEnabled(false) gives the lights back
   * and setEnabled(true) adopts them again. Lights beyond the pools are skipped ('pool full', with a warning
   * naming the `pools` value to set); other light types are skipped ('unsupported type'). Adopting a light twice
   * does nothing.
   * Shadowed spots get the pool's castShadow slots first (capped by pools.spotShadows); adopted point lights
   * lose their shadows. A light the game removes from the scene goes dark.
   * Caveat: while adopted, game code that READS `light.intensity` gets 0 (so do `clone()` and `toJSON()`); the
   * value it last wrote is in `light.userData.directedLighting.intensity`.
   * Caveat: a spot with a `map` (cookie) recompiles shaders on adoption and whenever a pool slot switches between
   * a textured and an untextured spot, because three's light set hash includes the map (warns once per light).
   * Give every adopted spot the same map, or keep textured spots unadopted.
   */
  adoptLights(lights: THREE.Light[]): { adopted: THREE.Light[]; skipped: LightAdoptionSkip[] };
  /** Gives adopted lights (every one without an argument) back to the game with their last-written intensity and castShadow. */
  releaseLights(lights?: THREE.Light[]): void;
  /**
   * Hands the game's materials to the kit: glass, water and foliage slots (per index) get the kit's materials,
   * keeping authored maps, within 16 samplers. Swaps and shadow flags go through the ledger, so
   * setEnabled(false) restores the game's materials. A second call leaves upgraded slots alone, as it does
   * kit-owned meshes and kit-made materials. The sampler check counts this rig's scene (lights, environment),
   * so it may run before the model is added. A mixed glass and opaque mesh keeps casting shadows.
   */
  adoptMaterials(gltfOrRoot: any, options?: AdoptMaterialsOptions): { upgraded: MaterialUpgrade[]; skipped: MaterialAdoptionSkip[] };
  /**
   * Shadow flags, trace stand-ins and material detection for a loaded model (swaps nothing by itself). With
   * `overhaul`, also takes the root over as overhaul does at creation, reading `gltf.animations` when given a
   * glTF result; `actors` and `animations` add to it for this call (an `actors` entry must be under the root).
   * Calling it twice on the same root adopts and merges nothing new. The model may be loose (scene.add it
   * afterwards) or already in the scene; under another group outside the scene it warns, since levels merge
   * at that group's transform. A track that animates the root itself is ignored with a warning.
   */
  prepareGLTF(gltfOrRoot: any, options?: { actors?: THREE.Object3D[]; animations?: THREE.AnimationClip[]; [key: string]: any }): ReturnType<typeof prepareGLTF>;
  /** The levels and actors overhaul has added so far, across creation and every rig.prepareGLTF; null without `overhaul`. */
  readonly overhaul: { levels: THREE.Object3D[]; actors: THREE.Object3D[] } | null;
  /** The `sun` option in effect. */
  readonly sunMode: 'drive' | 'add' | 'none';
  /** The `fillScale` option. */
  readonly fillScale: number;
  /** The `worldScale` option (scene units per metre). */
  readonly worldScale: number;
  /** Calls since creation of each entry point (overhaul's own take-over calls included). */
  readonly calls: { readonly update: number; readonly render: number; readonly adoptLights: number; readonly adoptMaterials: number; readonly addLevel: number; readonly addActor: number };
  /** True while `light` is adopted into the kit's pools. */
  isAdopted(light: THREE.Light): boolean;
  /**
   * Advances the kit one frame; call it once per frame after the camera moves. Centres the sky dome and stars
   * on the camera's world position (so they stay inside camera.far) and the sun's shadow map on `target`,
   * or on the camera when no target is given.
   */
  update(dt?: number, options?: { target?: THREE.Vector3 | null }): void;
  /**
   * Takes the kit out for good (scene switch, hot reload): reverts every ledger write (unless disabled, when the
   * game's values are already in place), removes and frees every kit-owned object, and deletes
   * globalThis.__directedLighting if it is this rig. Idempotent; afterwards update() does nothing and render()
   * calls renderer.render(scene, camera).
   */
  dispose(): void;
  /** Read-only integration report (see `runChecks`); writes nothing to the scene, the game's objects or the ledger. */
  check(): CheckReport;
  [key: string]: any;
}
export type CheckId =
  | 'renderer' | 'sky-radius' | 'environment' | 'foreign-lights-node' | 'actor-merged' | 'sampler-budget' | 'duplicate-sun'
  | 'fill-doubled' | 'render-loop' | 'world-scale' | 'pools' | 'takeover' | 'levels';
export interface CheckItem {
  id: CheckId;
  status: 'pass' | 'warn' | 'fail';
  /** One or two plain sentences on what was found. */
  message: string;
  /** An exact instruction to apply as written, or null when there is nothing to do. */
  fix: string | null;
}
export interface CheckReport {
  /** False only when an item is 'fail'. */
  ok: boolean;
  /** Every check, always in the same order. */
  items: CheckItem[];
}
/** Runs every integration check on `rig` (read-only); `rig.check()` calls it. */
export function runChecks(rig: DirectedLightingRig): CheckReport;
export interface OverhaulOptions {
  /** Objects that move but are neither skinned nor animated by a clip; each becomes an actor once it is in the scene. */
  actors?: THREE.Object3D[];
  /** Clips (beyond each glTF's own) whose tracks name objects that move. */
  animations?: THREE.AnimationClip[];
}
export interface LightAdoptionSkip {
  light: THREE.Light;
  reason: 'pool full' | 'unsupported type';
}
export function createDirectedLighting(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, options?: {
  environment?: 'sky' | THREE.Texture;
  /** Scene units per metre (100 for centimetres). Default 1. */
  worldScale?: number;
  /** On the first update and every 60th after, give the game's new opaque meshes castShadow/receiveShadow. Default true. */
  autoShadows?: boolean;
  /**
   * 'drive' (default): light the game's brightest shadow-casting DirectionalLight (else brightest, else add the
   * kit's and adopt a game sun added later) and scale its ambient/hemisphere fills by `fillScale`.
   * 'add': add the kit's sun beside the game's lights. 'none': no sun; daylight still drives the sky colours.
   */
  sun?: 'drive' | 'add' | 'none';
  /** With sun: 'drive', multiplies each game AmbientLight and HemisphereLight intensity. Default 0.35. */
  fillScale?: number;
  /**
   * 'kit' (default): the kit renders the frame (rig.render()) and owns tone mapping and exposure.
   * 'node': rig.outputNode(colour) for your own RenderPipeline; covers bloom, tone mapping, LUT and live grading,
   * vignette and grain (AO, contact shadows, SSR, SSGI, TRAA, motion blur, volumetrics, DoF are 'kit'-only); the kit
   * owns tone mapping and exposure. 'none': lighting only; renderer settings untouched, sun and sky scaled to the
   * game's exposure; rig.render() calls renderer.render(scene, camera).
   */
  post?: 'kit' | 'node' | 'none';
  /**
   * Sizes of the fixed pools that rig.adoptLights fills, created with the rig. Defaults: point = the quality
   * preset's lampLights.dynamic, spot 2, spotShadows 1 (the first spot slots that cast shadows; each costs one
   * of the 16 samplers per shader stage, capped at `spot`).
   */
  pools?: { point?: number; spot?: number; spotShadows?: number };
  /**
   * Makes the kit the scene's lighting in one call, the same as the take-over steps by hand. Defaults sun: 'drive'
   * and post: 'kit' (options you pass win). At creation, and on every later rig.prepareGLTF root, it runs
   * adoptMaterials, adoptLights on every PointLight and SpotLight, addActor on skinned meshes (their armature: the
   * lowest ancestor holding mesh and bones, if it holds no static meshes, else the mesh), objects animation tracks
   * name (a bone counts as its skinned mesh's armature) and listed `actors`, then addLevel on each other top-level
   * child holding opaque meshes. At creation each top-level scene child gets the actors rig.prepareGLTF(child)
   * would give it. A level child holding an actor stays a level without the actor's meshes. Kit-owned objects
   * are skipped.
   */
  overhaul?: boolean | OverhaulOptions;
  /**
   * Sets `globalThis.__directedLighting = rig` so `npx directed-lighting check --url <page>` can find the rig. The
   * same happens when the page URL has `?dl-debug=1`. An existing global that has a `check` function is kept.
   */
  debug?: boolean;
  [key: string]: any;
}): DirectedLightingRig;

// Shaders
export const BAKED_FLOOR: { occlusion: number; sky: number };
export const BAKED_AO: { amount: number };
export const BAKED_SUN: { band: number };
export const SKY_LIGHT: { specular: number; far: number };
export class SkyReflection extends THREE.EnvironmentNode {
  constructor(envNode: any, visibility: any);
}
export function applyBakedLight(material: any, options?: any): any;
export function applyFarLight(material: any, options?: any): any;

export const SURFACE: any;
export const HEX_TILING: { rate: number; contrast: number; turn: number };
export const LAMP_NIGHT: { sun: [number, number]; lens: number };
export function hash22(p: any): any;
export function hexTiles(coords: any, gx: any, gy: any, config?: any, options?: { context?: LightingContext }): any[];
export function hexRead(map: THREE.Texture, tiles: any[]): any;
export function hexNormal(map: THREE.Texture, tiles: any[]): any;
export function bumpOn(n: any, h: any): any;
export function makeVariationTexture(size?: number): THREE.DataTexture;
export const tangentView: any;
export function parallaxOcclusion(heightTexture: THREE.Texture | ((uv: any) => any), coords: any, depthUV: number, steps: number, strength: any): any;
export function tilingBreakRead(uvNode: any, gx: any, gy: any, variation: THREE.Texture, options?: { cellScale?: number; worldYFactor?: number }): (map: THREE.Texture | ((uv: any) => any)) => any;
export function stackCompressedTextures(textures: THREE.CompressedTexture[], name?: string): THREE.CompressedArrayTexture | null;
/** Packs matching uncompressed textures (same size, format, type, colour space) into one array texture read with `.depth(layer)`; null if they cannot be stacked. */
export function stackTextures(textures: THREE.Texture[], name?: string): THREE.DataArrayTexture | null;
export function createEmissiveMaterial(options?: any): THREE.MeshStandardNodeMaterial;
export function createLayeredSurfaceMaterial(options: any): THREE.MeshStandardNodeMaterial;
export const specularOcclusion: any;
export const horizonFade: any;
export const softenShadowTerminator: any;

export const STYLIZED_DEFAULTS: Record<string, any>;
export function createStylizedMaterial(options?: {
  name?: string;
  map?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  color?: THREE.ColorRepresentation;
  shadowTint?: THREE.ColorRepresentation;
  highlightTint?: THREE.ColorRepresentation;
  bands?: number;
  rampSmoothness?: number;
  wrap?: number;
  rimColor?: THREE.ColorRepresentation;
  rimPower?: number;
  rimStrength?: number;
  rimSunMask?: number;
  specularStrength?: number;
  specularGloss?: number;
  specularThreshold?: number;
  roughness?: number;
  metalness?: number;
  context?: LightingContext;
}): THREE.MeshStandardNodeMaterial;

export const FROND: any;
export const FOLIAGE_PRESETS: any;
export function fadeMask(options?: { context?: LightingContext }): any;
export function swayFoliage(material: any, options?: any): any;
export function createFoliageMaterial(options: any): THREE.MeshPhysicalNodeMaterial;

export const SPILLS: any;
export function createSpills(markers?: Array<{ id?: string; at: [number, number, number]; scale?: number; rot?: number }>, configOverrides?: any): any;

export const WATER_DEFAULTS: any;
export function createWaterMaterial(options?: { name?: string; env?: THREE.Texture | null; lightSets?: any; planarReflect?: boolean; config?: any; context?: LightingContext }): THREE.MeshPhysicalNodeMaterial;
export function createGlassMaterial(options?: { name?: string; colour?: THREE.ColorRepresentation; attenuationColor?: THREE.ColorRepresentation; attenuationDistance?: number; ior?: number; roughness?: number; transmission?: number; thickness?: number; dispersion?: number; env?: THREE.Texture | null; lightSets?: any }): THREE.MeshPhysicalNodeMaterial;

export const SUBSURFACE_DEFAULTS: any;
export function createSubsurfaceMaterial(options?: { name?: string; map?: THREE.Texture | null; normalMap?: THREE.Texture | null; thicknessNode?: any; env?: THREE.Texture | null; lightSets?: any; config?: any; context?: LightingContext }): THREE.MeshPhysicalNodeMaterial;
