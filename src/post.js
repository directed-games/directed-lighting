// WebGPU post-processing pipeline on Three.js r187 `RenderPipeline`:
// depth/normal prepass -> ambient-only GTAO + packed SSS contact shadows ->
// scene pass -> planar reflection composite -> optional SSR -> optional SSGI ->
// volumetric god rays -> selective bloom (+ optional lens flare) -> optional DoF ->
// motion blur -> TRAA (with sub-native fix) / FXAA / SMAA -> ACES/AgX tone mapping ->
// hourly 3D LUT + optional custom `.cube` LUT + live parametric color grading ->
// vignette -> optional chromatic aberration -> FSR 1 (EASU + RCAS) -> film grain.
import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, velocity, normalView, metalness, roughness, diffuseColor,
  int, min, renderOutput, vec3, vec4, float, uniform, screenUV, screenCoordinate, time,
  fract, dot, vec2, luminance, mix, select, texture3D, context,
  convertToTexture, perspectiveDepthToViewZ, positionView, positionWorld, positionLocal, normalize,
  smoothstep, abs, rtt, sin,
  interleavedGradientNoise, Fn, If,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { sss } from 'three/addons/tsl/display/SSSNode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { vxgi } from 'three/addons/lighting/vxgi/VXGINode.js';
import { recurrentDenoise } from 'three/addons/tsl/display/RecurrentDenoiseNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { lensflare } from 'three/addons/tsl/display/LensflareNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { chromaticAberration } from 'three/addons/tsl/display/ChromaticAberrationNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
import { applyMipBias } from './upscale.js';
import { reflectOutput, reflectBlend } from './reflect.js';
import { applyLiveColorGrade, createSceneExposureMeter } from './grading.js';
import { createGodraysEffect, createScreenSpaceGodrays, createVolumetricPass } from './volumetrics.js';
import { arriFalseColorNode, channelClippingNode, POST_OVERLAYS } from './diagnostics.js';
import { hasCompute } from './renderer.js';
import { defaultContext } from './context.js';

export const POST = {
  tone: 'aces',
  exposure: { agx: 1.12, aces: 1.08, neutral: 1.0 },
  bloom: { strength: 0.32, radius: 0.6, threshold: 1.6, karis: true },
  grade: { size: 32, intensity: 1.0 },
  grades: {
    day: { contrast: 1.14, saturation: 1.0, shadows: [0.93, 0.98, 1.08], highlights: [1.07, 1.0, 0.9], lift: 0.012 },
    dusk: { contrast: 1.15, saturation: 1.08, shadows: [0.96, 0.94, 1.1], highlights: [1.1, 0.99, 0.86], lift: 0.012 },
    night: { contrast: 1.08, saturation: 1.12, shadows: [0.95, 0.97, 1.08], highlights: [1.06, 1.0, 0.92], lift: 0.02 },
  },
  grain: 0.022,
  ao: { thickness: 1.0, power: 1.25, match: 0.25 },
  contact: { length: 0.6, thickness: 0.35, amount: 0.85 },
  vignette: 0.22,
  motionBlur: { amount: 0.5, samples: 12, most: 0.025 },
  lensflare: { threshold: 0.6, ghostSamples: 4, ghostSpacing: 0.25, ghostAttenuationFactor: 20, downSampleRatio: 4 },
  dof: { focusDistance: 12, focalLength: 10, bokehScale: 1.5 },
  chromaticAberration: { strength: 0.35, scale: 1.1 },
};

// The LOD dither pattern repeats after this many frames, which keeps the frame counter small enough
// to stay exact in a 32-bit float once multiplied in the shader.
const FADE_FRAMES = 64;

export const hourly = defaultContext.hourly;
export const GRADE_NAMES = Object.keys(POST.grades);

/** Builds a 3D float Data3DTexture color-grading LUT from a grade specification. */
export function makeGradeLUT(G, size = POST.grade.size) {
  const n = size, data = new Float32Array(n * n * n * 4);
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    let c = [r / (n - 1), g / (n - 1), b / (n - 1)];
    const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const hi = Math.min(1, Math.max(0, (lum - 0.25) / 0.6)), lo = 1 - hi;
    c = c.map((v, i) => v * (G.shadows[i] * lo + G.highlights[i] * hi));
    c = c.map((v) => (v - 0.5) * G.contrast + 0.5 + G.lift * (1 - v));
    const l2 = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    c = c.map((v) => Math.min(1, Math.max(0, l2 + (v - l2) * G.saturation)));
    const i = (b * n * n + g * n + r) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 1;
  }
  const lut = new THREE.Data3DTexture(data, n, n, n);
  lut.format = THREE.RGBAFormat;
  lut.type = THREE.FloatType;
  lut.minFilter = lut.magFilter = THREE.LinearFilter;
  lut.wrapS = lut.wrapT = lut.wrapR = THREE.ClampToEdgeWrapping;
  lut.colorSpace = THREE.NoColorSpace;
  lut.needsUpdate = true;
  return lut;
}

/** Builds a neutral identity 3D LUT texture (used as default placeholder for custom `.cube` LUT slot). */
export function makeIdentityLUT(size = 8) {
  const data = new Float32Array(size * size * size * 4);
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const i = (b * size * size + g * size + r) * 4;
    data[i] = r / (size - 1);
    data[i + 1] = g / (size - 1);
    data[i + 2] = b / (size - 1);
    data[i + 3] = 1;
  }
  const lut = new THREE.Data3DTexture(data, size, size, size);
  lut.format = THREE.RGBAFormat;
  lut.type = THREE.FloatType;
  lut.minFilter = lut.magFilter = THREE.LinearFilter;
  lut.wrapS = lut.wrapT = lut.wrapR = THREE.ClampToEdgeWrapping;
  lut.colorSpace = THREE.NoColorSpace;
  lut.needsUpdate = true;
  return lut;
}

function mergePostConfig(overrides) {
  if (!overrides) return POST;
  return {
    ...POST,
    ...overrides,
    exposure: { ...POST.exposure, ...(overrides.exposure || {}) },
    bloom: { ...POST.bloom, ...(overrides.bloom || {}) },
    grade: { ...POST.grade, ...(overrides.grade || {}) },
    grades: { ...POST.grades, ...(overrides.grades || {}) },
    ao: { ...POST.ao, ...(overrides.ao || {}) },
    contact: { ...POST.contact, ...(overrides.contact || {}) },
    motionBlur: { ...POST.motionBlur, ...(overrides.motionBlur || {}) },
    lensflare: { ...POST.lensflare, ...(overrides.lensflare || {}) },
    dof: { ...POST.dof, ...(overrides.dof || {}) },
    chromaticAberration: { ...POST.chromaticAberration, ...(overrides.chromaticAberration || {}) },
  };
}

/**
 * Tone-mapping + sRGB output + blended 3D LUT grades + optional custom `.cube` LUT +
 * live parametric coloration + vignette.
 * Shared with `pathtraced.js` so real-time and path-traced coloration stay identical.
 */
export function displayOf(colour, gradeAmount = uniform(POST.grade.intensity), {
  config = POST,
  customLut = null,
  context: ctx = defaultContext,
  ownedTextures = null,
} = {}) {
  const display = renderOutput(colour);
  const names = Object.keys(config.grades);
  const lutTexNodes = names.map((name) => {
    const lutTex = makeGradeLUT(config.grades[name], config.grade.size);
    if (ownedTextures) ownedTextures.push(lutTex);
    return texture3D(lutTex);
  });
  // Pass texture3D nodes as Fn arguments so static graph traversal (e.g. dispose/tests) sees them,
  // while skipping all 3D LUT texture fetches on the GPU when gradeAmount is 0.
  let rgb = Fn(([disp, ...luts]) => {
    const out = disp.rgb.toVar();
    If(gradeAmount.greaterThan(0.001), () => {
      let sum = null;
      for (let i = 0; i < luts.length; i++) {
        const g = lut3D(disp, luts[i], config.grade.size, gradeAmount).rgb;
        const part = g.mul(ctx.hourly.grades.element(i));
        sum = sum ? sum.add(part) : part;
      }
      if (sum) out.assign(sum);
      if (customLut) {
        If(customLut.mix.greaterThan(0.001), () => {
          const customRgb = lut3D(vec4(out, 1), customLut.texNode, customLut.size, gradeAmount).rgb;
          out.assign(mix(out, customRgb, customLut.mix));
        });
      }
    });
    return out;
  })(display, ...lutTexNodes);

  // Live parametric color grading (zero shader rebuilds)
  if (ctx.liveGrade) rgb = applyLiveColorGrade(rgb, ctx.liveGrade);

  const centred = screenUV.sub(0.5);
  return vec4(rgb.mul(float(1).sub(dot(centred, centred).mul(config.vignette * 2.4))), 1);
}

/**
 * Writes the kit's tone mapping and its base exposure to `renderer`, through `ledger` when given.
 * The kit owns both whenever it tone maps the frame (`post: 'kit'` and `post: 'node'`).
 */
export function applyTone(renderer, tone = POST.tone, configOverrides = null, ledger = null) {
  const P = mergePostConfig(configOverrides);
  const write = (key, value) => {
    if (ledger) ledger.set(renderer, key, value);
    else renderer[key] = value;
  };
  const mapping = tone === 'aces'
    ? THREE.ACESFilmicToneMapping
    : tone === 'neutral'
      ? THREE.NeutralToneMapping
      : THREE.AgXToneMapping;
  write('toneMapping', mapping);
  write('toneMappingExposure', P.exposure[tone] ?? 1);
}

// Lights, shadows, PMREM and reflector nodes belong to the scene, not to the post graph.
const SCENE_OWNED = [THREE.ShadowNode, THREE.AnalyticLightNode, THREE.PMREMNode, THREE.ReflectorNode];

/**
 * Frees every render target the post graph under `roots` built: pass, RTT and display nodes
 * (bloom, GTAO, SSS, SSR, SSGI, TRAA, SMAA, FSR, blurs, god rays). `RenderPipeline.dispose()` only
 * frees its own quad material, so without this a rebuilt post leaks the old one's targets.
 */
function disposeGraph(roots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const n = stack.pop();
    if (!n || !n.isNode || seen.has(n)) continue;
    seen.add(n);
    for (const child of n.getChildren()) stack.push(child);
  }
  for (const n of seen) {
    if (n.dispose === THREE.Node.prototype.dispose) continue;
    if (SCENE_OWNED.some((Type) => Type && n instanceof Type)) continue;
    n.dispose();
  }
}

// Selective bloom over `colour` with optional Karis firefly suppression; returns the summed colour and the bloom pass.
function addBloom(colour, P, ctx, scale = 1) {
  let bloomInput = colour;
  if (P.bloom.karis !== false) {
    // Soft inverse-luminance compression above 8.0 suppresses single-pixel HDR firefly flicker
    // without altering normal specular or emissive energy.
    const luma = luminance(colour.rgb.max(vec3(0)));
    const fireflyDamp = float(1).div(float(1).add(luma.sub(8.0).max(0).mul(0.15)));
    bloomInput = vec4(colour.rgb.mul(fireflyDamp), colour.a);
  }
  const bloomPass = bloom(bloomInput, ctx.hourly.bloom.mul(ctx.hourly.bloomGain), P.bloom.radius, P.bloom.threshold);
  bloomPass.setResolutionScale(bloomPass.getResolutionScale() * scale);
  return { colour: colour.add(bloomPass), bloomPass };
}

// Banding-free Interleaved Gradient Noise film grain on the display colour, weaker in highlights.
function addGrain(display, P) {
  const jitter = vec2(fract(time).mul(64), fract(time.mul(1.6180339)).mul(64));
  const noise = interleavedGradientNoise(screenCoordinate.xy.add(jitter)).sub(0.5);
  return vec4(display.rgb.add(noise.mul(P.grain).mul(float(1).sub(luminance(display.rgb).mul(0.6)))), 1);
}

// Custom `.cube` LUT slot, live swappable without rebuilding: identity until `set` installs one;
// `set(null)` reverts to the hourly LUTs alone.
function createCustomLut() {
  const identityLut = makeIdentityLUT(8);
  const lut = {
    texNode: texture3D(identityLut),
    size: uniform(8),
    mix: uniform(0),
    activeTexture: null,
    set(lutTexture, size = 32) {
      if (!lutTexture) {
        lut.texNode.value = identityLut;
        lut.size.value = 8;
        lut.mix.value = 0;
        lut.activeTexture = null;
        return;
      }
      lut.texNode.value = lutTexture;
      lut.size.value = size;
      lut.mix.value = 1;
      lut.activeTexture = lutTexture;
    },
    dispose() { identityLut.dispose(); },
  };
  return lut;
}

/**
 * The scene-colour-only part of the kit's post: bloom (if `quality.bloom`), tone mapping, hourly and
 * custom LUTs, live grading and vignette (`displayOf`), and grain (if `quality.grain`). Use `node` as a
 * host `RenderPipeline`'s output with `pipeline.outputColorTransform = false`; tone mapping comes from
 * `renderer.toneMapping`. Pass `gradeAmount` and `customLut` to share them between several nodes.
 */
export function createPostNode(colorNode, quality = {}, {
  context: ctx = defaultContext,
  config: configOverrides = null,
  gradeAmount = null,
  customLut = null,
} = {}) {
  if (!colorNode || !colorNode.isNode) {
    throw new Error(`createPostNode: expected a TSL node for the scene colour, got ${String(colorNode)}. Cause: a texture or plain value was passed. Fix: pass your scene pass colour, e.g. pass(scene, camera).getTextureNode('output').`);
  }
  const P = mergePostConfig(configOverrides);
  const lut = customLut || createCustomLut();
  const amount = gradeAmount || uniform(P.grade.intensity);
  return buildPostNode(colorNode, quality, P, ctx, amount, lut, !customLut);
}

/**
 * Grade uniforms to share between several `createPostNode` graphs (pass `gradeAmount` and `customLut`),
 * so one `setCustomLUT` or grade change reaches all of them.
 */
export function createPostGrade(configOverrides = null) {
  const P = mergePostConfig(configOverrides);
  const lut = createCustomLut();
  return { gradeAmount: uniform(P.grade.intensity), customLut: lut, setCustomLUT: lut.set, dispose: lut.dispose };
}

function buildPostNode(colorNode, quality, P, ctx, amount, lut, ownsLut) {
  let colour = colorNode;
  let bloomPass = null;
  if (quality.bloom) {
    const b = addBloom(colour, P, ctx);
    colour = b.colour;
    bloomPass = b.bloomPass;
  }
  const ownedTextures = [];
  let node = displayOf(colour, amount, { config: P, customLut: lut, context: ctx, ownedTextures });
  if (quality.grain) node = addGrain(node, P);
  return {
    node,
    gradeAmount: amount,
    /** Installs a loaded `.cube` 3D LUT texture live (pass null to revert to hourly LUTs). */
    setCustomLUT: lut.set,
    /** The LUT slot; pass it as `customLut` to share it with another node. */
    customLut: lut,
    /** Frees the grade LUTs, bloom pass, and identity LUT this call made (shared `customLut` is kept). */
    dispose() {
      if (bloomPass && typeof bloomPass.dispose === 'function') bloomPass.dispose();
      for (const tex of ownedTextures) tex.dispose();
      ownedTextures.length = 0;
      if (ownsLut) lut.dispose();
    },
  };
}

/**
 * Per-material velocity selector used in `scenePass.setMRT({ output, velocity: worldVelocity.select })`.
 * Reads `material.userData.worldVelocity` (`'still' | 'sky' | 'zero' | (wv, builder) => Node`) only
 * inside the MRT scene pass, so materials never need `material.mrtNode` and stay safe in non-MRT
 * render targets (PMREMGenerator, ReflectionProbe, CubeCamera, LightProbeGrid, prePass).
 */
class WorldVelocitySelectorNode extends THREE.Node {
  static get type() { return 'WorldVelocitySelectorNode'; }

  constructor(worldVelocity) {
    super('vec2');
    this.worldVelocity = worldVelocity;
  }

  setup(builder) {
    const mode = builder && builder.material && builder.material.userData
      ? builder.material.userData.worldVelocity
      : null;
    if (mode === 'zero') return this.worldVelocity.zero;
    if (mode === 'still') return this.worldVelocity.still;
    if (mode === 'sky') return this.worldVelocity.sky(normalize(positionLocal));
    if (typeof mode === 'function') return mode(this.worldVelocity, builder);
    return velocity;
  }
}

/**
 * World-space motion vector helper for TRAA / TAAU / motion blur
 * (adapted from mrdoob, Codevember 2026 Day 19 `materials.js`, MIT).
 *
 * Computes NDC screen motion directly from unjittered `seen` / `seenBefore` camera view-projection
 * matrices and `positionWorld`. Set `material.userData.worldVelocity = 'still'` on static geometry
 * and camera-snapping clipmap rings so model-matrix snaps never emit bogus velocity spikes, `'sky'`
 * on infinity sky domes, `'zero'` on additive particles/fog/glare, or a custom `(wv, builder) => node`
 * callback (e.g. `wv.moving(step)`). Call `update(camera)` each frame before `pipeline.render()`
 * while `camera.projectionMatrix` is unjittered.
 */
export function createWorldVelocity() {
  const seen = uniform(new THREE.Matrix4());
  const seenBefore = uniform(new THREE.Matrix4());
  const rotSeen = uniform(new THREE.Matrix4());
  const rotBefore = uniform(new THREE.Matrix4());
  const _rotView = new THREE.Matrix4();
  let initialized = false;

  const projectDelta = (curM, prevM, curP, prevP) => {
    const now = curM.mul(curP);
    const before = prevM.mul(prevP);
    return now.xy.div(now.w).sub(before.xy.div(before.w));
  };

  const still = projectDelta(seen, seenBefore, vec4(positionWorld, 1), vec4(positionWorld, 1));
  const moving = (step) => projectDelta(seen, seenBefore, vec4(positionWorld, 1), vec4(positionWorld.sub(step), 1));
  const sky = (dir) => projectDelta(rotSeen, rotBefore, vec4(dir, 1), vec4(dir, 1));
  const zero = vec2(0);

  const api = {
    still,
    moving,
    sky,
    zero,
    seen,
    seenBefore,
    /** Updates unjittered current/previous view-projection matrices from `camera`. */
    update(camera) {
      camera.updateMatrixWorld();
      if (initialized) {
        seenBefore.value.copy(seen.value);
        rotBefore.value.copy(rotSeen.value);
      }
      seen.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      // Strip translation for infinity-parallax sky rotation velocity.
      _rotView.copy(camera.matrixWorldInverse);
      _rotView.elements[12] = 0;
      _rotView.elements[13] = 0;
      _rotView.elements[14] = 0;
      rotSeen.value.multiplyMatrices(camera.projectionMatrix, _rotView);
      if (!initialized) {
        seenBefore.value.copy(seen.value);
        rotBefore.value.copy(rotSeen.value);
        initialized = true;
      }
    },
    /** Resets previous matrices on the next `update()` (e.g. after a hard camera cut). */
    reset() { initialized = false; },
  };
  api.select = new WorldVelocitySelectorNode(api);
  return api;
}

export function createPost(renderer, scene, camera, quality = {}, {
  tone = POST.tone,
  occlusion = null,
  contactDepth = 'auto',
  volumetricScene = null,
  froxelFog = null,
  raytracing = null,
  sun = null,
  sky = null,
  godraysLight = null,
  upscale = { scale: 1, sharpness: 2, fsr: false },
  mirror = null,
  exposureMeter: exposureMeterOption = null,
  config: configOverrides = null,
  ledger = null,
  context: ctx = defaultContext,
} = {}) {
  const P = mergePostConfig(configOverrides);
  const scale = upscale.scale ?? 1;
  applyMipBias(renderer, scale, { context: ctx, ledger });
  applyTone(renderer, tone, configOverrides, ledger);

  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false;

  const useTRAA = quality.aa === 'traa';
  const useTAAU = quality.aa === 'taau';
  const useTemporal = useTRAA || useTAAU;
  const moving = useTemporal || !!quality.motionBlur;
  const useVXGI = !!quality.vxgi && hasCompute(renderer);
  const useSSGI = !!quality.ssgi && !useVXGI;
  const useSSR = !!quality.ssr;
  const ssrStochastic = !!(useSSR && typeof quality.ssr === 'object' && quality.ssr.stochastic);
  const needsNormals = useSSGI || useSSR || useVXGI;
  const needsDiffuse = useSSGI || useVXGI || ssrStochastic;

  const scenePass = pass(scene, camera, useTemporal || !quality.msaa ? { samples: 0 } : undefined);
  const worldVelocity = moving ? createWorldVelocity() : null;
  if (moving || mirror || needsNormals) {
    const targets = mrt({
      output,
      ...(moving ? { velocity: worldVelocity.select } : {}),
      ...(mirror ? { reflect: reflectOutput() } : {}),
      ...(needsNormals ? { normal: normalView } : {}),
      ...(needsDiffuse ? { diffuseColor } : {}),
      ...(useSSR ? { metalrough: vec2(metalness, roughness) } : {}),
    });
    if (mirror) targets.setBlendMode('reflect', reflectBlend());
    scenePass.setMRT(targets);
  }
  scenePass.setResolutionScale(scale);

  const depth = scenePass.getTextureNode('depth');
  let colour = scenePass.getTextureNode('output');
  if (mirror) colour = mirror.composite(colour, scenePass.getTextureNode('reflect'));

  let aoPass = null, bloomPass = null, prePass = null;
  let aoCamera = null, near = null, far = null;
  // Every ambient-occlusion term and every sun-shadow term the scene pass applies, multiplied
  // together by ONE context node. three flattens nested context nodes with an object spread, so two
  // nested contexts that both define `getAO` (or `getShadow`) do not compose: the inner one replaces
  // the outer. Stages push their term here instead of wrapping `scenePass.contextNode`.
  const aoTerms = [];
  const shadowTerms = [];
  let tracer = null;
  let tracerTerms = null;
  const product = (terms) => terms.reduce((a, b) => a.mul(b));
  function installLightingContext() {
    const value = {};
    if (aoTerms.length) {
      const occlusion = product(aoTerms);
      value.getAO = (inputNode, { material }) => {
        if (material.transparent === true) return inputNode;
        return inputNode !== null ? inputNode.mul(occlusion) : occlusion;
      };
    }
    if (shadowTerms.length && sun) {
      const shade = product(shadowTerms);
      value.getShadow = ({ light, shadowColorNode }) => (light === sun ? shadowColorNode.mul(shade) : shadowColorNode);
    }
    scenePass.contextNode = value.getAO || value.getShadow ? context(value) : null;
    // PassNode caches its merged context on its own version.
    scenePass.needsUpdate = true;
  }
  /** Adds (or with `null` removes) a ray tracer's AO and sun-shadow terms. Idempotent. */
  function setRayTracing(next) {
    const usable = next && typeof next.aoNode === 'function' && typeof next.shadowNode === 'function' ? next : null;
    if (usable !== tracer) {
      if (tracerTerms) {
        aoTerms.splice(aoTerms.indexOf(tracerTerms.ao), 1);
        if (tracerTerms.shadow) shadowTerms.splice(shadowTerms.indexOf(tracerTerms.shadow), 1);
      }
      tracer = usable;
      tracerTerms = usable ? { ao: usable.aoNode(), shadow: sun ? usable.shadowNode() : null } : null;
      if (tracerTerms) {
        aoTerms.push(tracerTerms.ao);
        if (tracerTerms.shadow) shadowTerms.push(tracerTerms.shadow);
      }
      // Only on a change: a new context node recompiles every scene material.
      installLightingContext();
    }
  }

  // SSGI computes its own ambient occlusion term, so GTAO on top would darken twice. VXGI keeps GTAO:
  // its voxel AO is too coarse for creases, and is only used when GTAO is not running.
  // Screen-space contact shadows (`SSSNode`) are decoupled from `quality.ao` so they still work when
  // GTAO is disabled, and can fall back to `scenePass` depth when no `occlusion` prepass scene is used.
  const useAO = !!quality.ao && !useSSGI;
  const useContact = !!(quality.contact && sun);
  const usePrepassContact = useContact && !!occlusion && contactDepth !== 'scene';
  const useSceneContact = useContact && !usePrepassContact;
  let contactPass = null;
  if (occlusion && (useAO || usePrepassContact)) {
    aoCamera = new THREE.PerspectiveCamera();
    near = uniform(camera.near);
    far = uniform(camera.far);
    prePass = pass(occlusion, aoCamera, { samples: 0 });
    prePass.setMRT(mrt({ output: normalView }));
    prePass.setResolutionScale(scale);
    const preDepth = prePass.getTextureNode('depth');
    if (useAO) {
      aoPass = ao(preDepth, prePass.getTextureNode(), aoCamera);
      aoPass.resolutionScale = quality.ao.scale * scale;
      aoPass.samples.value = quality.ao.samples;
      aoPass.radius.value = quality.ao.radius;
      aoPass.thickness.value = P.ao.thickness;
      aoPass.scale.value = P.ao.power;
      aoPass.useTemporalFiltering = !!quality.ao.temporal && useTemporal;
    }

    let contact = float(1);
    if (usePrepassContact) {
      const sssPass = sss(preDepth, aoCamera, sun);
      sssPass.maxDistance.value = P.contact.length;
      sssPass.thickness.value = P.contact.thickness;
      sssPass.quality.value = quality.contact.quality;
      sssPass.resolutionScale = quality.contact.scale * scale;
      contact = sssPass.getTextureNode().sample(screenUV).r;
      contactPass = sssPass;
    }
    // Nearest filtering makes this texture unfilterable, so every lit material reads it with
    // `textureLoad` and spends none of WebGPU's 16 samplers per shader stage on it. It is the same
    // size as the scene pass, so a nearest read at `screenUV` returns the exact texel.
    const packed = convertToTexture(vec4(
      aoPass ? aoPass.getTextureNode().sample(screenUV).r : float(1),
      perspectiveDepthToViewZ(preDepth.sample(screenUV), near, far),
      contact,
      1,
    ), null, null, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    if (scale < 1) packed.setResolutionScale(scale);
    const read = packed.sample(screenUV);
    const own = float(1).sub(smoothstep(P.ao.match, P.ao.match * 3, abs(positionView.z.sub(read.g)).div(positionView.z.negate().mul(0.02).add(1))));
    if (aoPass) aoTerms.push(mix(float(1), read.r, own.mul(quality.ao.amount)));
    if (usePrepassContact) shadowTerms.push(mix(float(1), read.b, own.mul(P.contact.amount)));
  }

  installLightingContext();
  // Optional real-time GPU BVH ray-traced sun shadows & RTAO
  setRayTracing(raytracing);

  // Scene-depth fallback for SSS contact shadows when no occlusion prepass scene is used (e.g. procedural terrains).
  if (useSceneContact) {
    contactPass = sss(depth, camera, sun);
    contactPass.maxDistance.value = P.contact.length;
    contactPass.thickness.value = P.contact.thickness;
    contactPass.quality.value = quality.contact.quality;
    contactPass.resolutionScale = quality.contact.scale * scale;
    const isScene = depth.r.lessThan(0.99999).select(float(1), float(0));
    const contactFactor = contactPass.getTextureNode().sample(screenUV).r;
    colour = vec4(colour.rgb.mul(mix(float(1), contactFactor, isScene.mul(P.contact.amount))), colour.a);
  }

  // Real-time Screen-Space Reflections (SSR) for curved metals & glossy walls
  // Supports first-gen mirror SSR and second-gen stochastic GGX SSR + optional RecurrentDenoiseNode.
  let ssrPass = null;
  let ssrDenoise = null;
  if (useSSR) {
    const ssrCfg = typeof quality.ssr === 'object' ? quality.ssr : {};
    const mr = scenePass.getTextureNode('metalrough');
    const ssrNorm = scenePass.getTextureNode('normal');
    // SSRNode samples its colour input as a texture; after the planar-reflection composite it is an expression.
    ssrPass = ssr(convertToTexture(colour), depth, ssrNorm, {
      stochastic: !!ssrCfg.stochastic,
      binaryRefine: !!ssrCfg.binaryRefine,
      reflectNonMetals: !!ssrCfg.reflectNonMetals,
      metalnessNode: mr.r,
      roughnessNode: mr.g,
      ...(ssrCfg.stochastic ? { diffuseNode: scenePass.getTextureNode('diffuseColor') } : {}),
      camera,
    });
    ssrPass.resolutionScale = (ssrCfg.scale ?? 0.5) * scale;
    ssrPass.maxDistance.value = ssrCfg.maxDistance ?? 15;
    ssrPass.quality.value = ssrCfg.quality ?? 0.5;
    ssrPass.thickness.value = ssrCfg.thickness ?? 0.15;
    let ssrTex = ssrPass.getTextureNode();
    if (ssrCfg.denoise) {
      ssrDenoise = recurrentDenoise(ssrTex, camera, {
        depth,
        normal: ssrNorm,
        metalRoughness: mr,
        raw: ssrTex,
        mode: 'specular',
        accumulate: false,
      });
      ssrTex = ssrDenoise;
    }
    // SSRNode returns reflected radiance already weighted by Fresnel and distance, with the ray hit
    // distance in alpha (it drives the roughness blur). It is not an opacity, so the result is added.
    colour = vec4(colour.rgb.add(ssrTex.rgb), colour.a);
  }

  // Real-time Voxel Cone Traced Global Illumination (VXGINode, WebGPU compute only, capped <=128³)
  let vxgiPass = null;
  if (useVXGI) {
    const vxCfg = typeof quality.vxgi === 'object' ? quality.vxgi : {};
    const vxRes = Math.min(128, Math.max(32, vxCfg.resolution ?? 128));
    vxgiPass = vxgi(depth, scenePass.getTextureNode('normal'), scene, camera, vxRes);
    vxgiPass.coneCount.value = vxCfg.coneCount ?? 3;
    vxgiPass.coneAngle.value = vxCfg.coneAngle ?? 40;
    vxgiPass.giIntensity.value = vxCfg.intensity ?? 1.0;
    vxgiPass.aoIntensity.value = vxCfg.aoIntensity ?? 0.9;
    vxgiPass.bounces = vxCfg.bounces ?? 1;
    vxgiPass.useTemporalFiltering = useTemporal;
    const vxGI = vxgiPass.getGINode();
    const vxAO = vxgiPass.getAONode();
    const albedo = scenePass.getTextureNode('diffuseColor');
    // `getGINode()` is irradiance (mean cone radiance x PI); a Lambert surface reflects albedo / PI of it.
    const bounce = albedo.rgb.mul(vxGI.rgb).div(Math.PI);
    // With GTAO in the scene pass the frame is already occluded; the voxel AO would darken it twice.
    // Mask voxel AO off sky and bright direct-sun highlights so only shaded/indirect light is attenuated.
    const vxScene = depth.r.lessThan(0.99999).select(float(1), float(0));
    const vxSunLo = vxCfg.sunThreshold ?? 3.5;
    const vxSunlit = smoothstep(vxSunLo, vxSunLo * 2.5, luminance(colour.rgb));
    const vxKeep = mix(float(1), vxAO.r, vxScene.mul(vxSunlit.oneMinus()).mul(0.55));
    const lit = aoPass ? colour.rgb : colour.rgb.mul(vxKeep);
    colour = vec4(lit.add(bounce), colour.a);
  }

  // Real-time Screen-Space Global Illumination (SSGI) + optional RecurrentDenoiseNode
  // Energy-conserving masking & input clamp adapted from mrdoob, Codevember 2026 Day 19 (`post-processing.js`, MIT):
  //   1. Clamp bright sunlit patches fed into SSGI so they do not sparkle.
  //   2. Convert Three's linear horizon fraction (1 - 2h/pi) to cosine-weighted sin^2(ao * pi/2).
  //   3. Mask AO off sky and direct-sunlit highlights so direct sun is never darkened in creases.
  let ssgiPass = null;
  let ssgiDenoise = null;
  if (useSSGI) {
    const giCfg = typeof quality.ssgi === 'object' ? quality.ssgi : {};
    const giNorm = scenePass.getTextureNode('normal');
    const giMax = giCfg.maxInput ?? 24;
    const giInput = Number.isFinite(giMax)
      ? rtt(vec4(colour.rgb.min(giMax), 1), null, null, { resolutionScale: scale })
      : colour;
    ssgiPass = ssgi(giInput, depth, giNorm, camera);
    ssgiPass.resolutionScale = (giCfg.scale ?? 0.5) * scale;
    ssgiPass.sliceCount.value = giCfg.slices ?? 1;
    ssgiPass.stepCount.value = giCfg.steps ?? 10;
    ssgiPass.giIntensity.value = giCfg.intensity ?? 5;
    ssgiPass.aoIntensity.value = giCfg.aoIntensity ?? 0.8;
    ssgiPass.radius.value = giCfg.radius ?? 10;
    ssgiPass.useTemporalFiltering = useTemporal;
    let gi = ssgiPass.getGINode();
    const giAO = ssgiPass.getAONode();
    const albedo = scenePass.getTextureNode('diffuseColor');
    if (giCfg.denoise) {
      ssgiDenoise = recurrentDenoise(gi, camera, {
        depth,
        normal: giNorm,
        diffuse: albedo,
        raw: gi,
        mode: 'diffuse',
        accumulate: false,
      });
      gi = ssgiDenoise;
    }
    const giOpen = giCfg.cosineAO === false ? giAO.r : sin(giAO.r.clamp(0, 1).mul(Math.PI / 2)).pow(2);
    const giScene = depth.r.lessThan(0.99999).select(float(1), float(0));
    const giSunLo = giCfg.sunThreshold ?? 3.5;
    const giSunlit = smoothstep(giSunLo, giSunLo * 2.5, luminance(colour.rgb));
    const giAoStrength = giCfg.aoStrength ?? 0.5;
    const giKeep = mix(float(1), giOpen, giScene.mul(giSunlit.oneMinus()).mul(giAoStrength));
    colour = vec4(colour.rgb.mul(giKeep).add(albedo.rgb.mul(gi.rgb).mul(giScene)), colour.a);
  }

  // Optional 3-pass WebGPU Compute Froxel Volumetric Fog (single hardware trilinear fetch)
  if (froxelFog && froxelFog.supported) {
    colour = froxelFog.applyTo(colour, depth);
  }

  // Half-resolution denoised 3D raymarched volumetric fog pass (VolumeNodeMaterial)
  let volumetricCtrl = null;
  if (quality.volumetricFog !== false && volumetricScene) {
    const vfCfg = typeof quality.volumetricFog === 'object' ? quality.volumetricFog : {};
    volumetricCtrl = createVolumetricPass({
      volumetricScene,
      sceneDepthNode: depth.sample(screenUV),
      camera,
      renderScale: scale,
      resolutionScale: vfCfg.scale ?? 0.5,
      blurSigma: vfCfg.blur ?? 2.0,
      intensity: vfCfg.intensity ?? 1.0,
    });
    colour = vec4(colour.rgb.add(volumetricCtrl.node.rgb), colour.a);
  }

  // Volumetric God Rays (shadow-map raymarched when a non-CSM light is given, or screen-space radial shafts)
  let godraysCtrl = null;
  if (quality.godrays) {
    const grCfg = typeof quality.godrays === 'object' ? quality.godrays : {};
    const targetLight = godraysLight || sun;
    const canShadowRaymarch = grCfg.mode === 'shadow' && targetLight && targetLight.castShadow && !(targetLight.shadow && targetLight.shadow.shadowNode);
    if (canShadowRaymarch) {
      godraysCtrl = createGodraysEffect({
        colourNode: colour,
        depthNode: depth,
        camera,
        light: targetLight,
        config: grCfg,
        resolutionScale: scale,
      });
      colour = godraysCtrl.node;
    } else if (sky || sun) {
      godraysCtrl = createScreenSpaceGodrays({ depthNode: depth, config: grCfg });
      colour = vec4(colour.rgb.add(godraysCtrl.node), colour.a);
    }
  }

  const low = (node) => rtt(node, null, null, { resolutionScale: scale });

  // Resolve temporal AA (TRAA / TAAU) BEFORE bloom so bloom never smears jittered sub-pixel
  // highlights or horizon silhouettes across the temporal neighborhood clamp (Day 19 ordering).
  let traaPass = null;
  if (useTAAU) {
    if (scale < 1 && !colour.isPassTextureNode) colour = low(colour);
    colour = taau(colour, depth, scenePass.getTextureNode('velocity'), camera);
  } else if (useTRAA) {
    if (scale < 1 && !colour.isPassTextureNode) colour = low(colour);
    traaPass = traa(colour, depth, scenePass.getTextureNode('velocity'), camera);
    if (scale < 1) {
      const offset = traaPass.setViewOffset.bind(traaPass), before = traaPass.updateBefore.bind(traaPass);
      traaPass.setViewOffset = (w, h) => offset(Math.round(w * scale), Math.round(h * scale));
      let madeFor = '';
      traaPass.updateBefore = (frame) => {
        before(frame);
        const history = traaPass._historyRenderTarget, current = traaPass.depthNode.value;
        if (!history || !current || !current.image || current.image.width !== history.width || current.image.height !== history.height) return;
        const key = `${history.width}x${history.height}`;
        if (madeFor !== key) {
          const fresh = new THREE.DepthTexture(history.width, history.height);
          fresh.format = current.format;
          fresh.type = current.type;
          history.depthTexture.dispose();
          history.depthTexture = fresh;
          traaPass._previousDepthNode.value = fresh;
          madeFor = key;
        }
        frame.renderer.copyTextureToTexture(current, history.depthTexture);
      };
    }
    colour = traaPass;
  }

  if (quality.bloom) {
    ({ colour, bloomPass } = addBloom(colour, P, ctx, useTAAU ? 1 : scale));
    if (quality.lensflare) {
      const lfCfg = typeof quality.lensflare === 'object' ? { ...P.lensflare, ...quality.lensflare } : P.lensflare;
      const flare = lensflare(bloomPass, {
        threshold: lfCfg.threshold,
        ghostSamples: lfCfg.ghostSamples,
        ghostSpacing: lfCfg.ghostSpacing,
        ghostAttenuationFactor: lfCfg.ghostAttenuationFactor,
        downSampleRatio: lfCfg.downSampleRatio,
      });
      colour = colour.add(flare);
    }
  }

  // Depth of Field (Bokeh)
  let dofControls = null;
  if (quality.dof) {
    const dofCfg = typeof quality.dof === 'object' ? { ...P.dof, ...quality.dof } : P.dof;
    const focusDistance = uniform(dofCfg.focusDistance);
    const focalLength = uniform(dofCfg.focalLength);
    const bokehScale = uniform(dofCfg.bokehScale);
    const camNear = uniform(camera.near);
    const camFar = uniform(camera.far);
    const viewZ = perspectiveDepthToViewZ(depth, camNear, camFar);
    colour = dof(colour, viewZ, focusDistance, focalLength, bokehScale);
    dofControls = { focusDistance, focalLength, bokehScale, _near: camNear, _far: camFar };
  }

  if (quality.motionBlur) {
    const MB = P.motionBlur;
    const v = scenePass.getTextureNode('velocity').xy.mul(MB.amount), len = v.length();
    colour = motionBlur(low(colour), v.mul(min(float(1), float(MB.most).div(len.max(1e-6)))), int(MB.samples));
  }

  // GPU scene exposure metering on a small pre-tonemap HDR image (zero GPU cost while disabled;
  // single-frame camera-cut snap and zero CPU readback stalls).
  const meterCfg = typeof exposureMeterOption === 'object' && exposureMeterOption ? exposureMeterOption : {};
  const exposureMeter = createSceneExposureMeter(colour, renderer, {
    enabled: exposureMeterOption === true || !!meterCfg.enabled,
    depthNode: depth,
    camera,
    ...meterCfg,
  });
  colour = exposureMeter.node;

  // Custom `.cube` LUT slot (live swappable without rebuilding pipeline)
  const customLut = createCustomLut();
  const ownedTextures = [];

  const gradeAmount = uniform(P.grade.intensity);
  const hdrForOverlay = colour;
  let display = displayOf(colour, gradeAmount, { config: P, customLut, context: ctx, ownedTextures });

  // Chromatic Aberration
  let caStrength = null;
  if (quality.chromaticAberration) {
    const caCfg = typeof quality.chromaticAberration === 'object' ? { ...P.chromaticAberration, ...quality.chromaticAberration } : P.chromaticAberration;
    caStrength = uniform(caCfg.strength);
    display = chromaticAberration(display, caStrength, vec2(0.5, 0.5), caCfg.scale);
  }

  if (quality.aa === 'fxaa') display = fxaa(scale < 1 ? low(display) : display);
  if (quality.aa === 'smaa') {
    const smaaPass = smaa(scale < 1 ? low(display) : rtt(display));
    if (scale < 1) {
      const size = smaaPass.setSize.bind(smaaPass);
      smaaPass.setSize = (w, h) => size(Math.round(w * scale), Math.round(h * scale));
    }
    display = smaaPass;
  }

  const sharpness = uniform(upscale.sharpness ?? 0.25);
  // TAAU handles native-resolution temporal upscaling directly; skip FSR 1 spatial upscale when TAAU is active.
  if (upscale.fsr && !useTAAU) display = fsr1(low(display), sharpness);
  if (quality.grain) {
    display = addGrain(display, P);
  }

  // Zero-rebuild live Look-Dev Post Overlay (`none`, `false-color` ARRI LogC3, `clipping` per-channel clip)
  const overlayIndex = uniform(0);
  let overlayMode = 'none';
  const falseColorRgb = arriFalseColorNode(hdrForOverlay.rgb);
  const clippingRgb = channelClippingNode(display.rgb);
  const overlayedRgb = select(
    overlayIndex.greaterThan(1.5),
    clippingRgb,
    select(overlayIndex.greaterThan(0.5), falseColorRgb, display.rgb),
  );
  pipeline.outputNode = vec4(overlayedRgb, 1);

  return {
    pipeline,
    scenePass,
    gradeAmount,
    sharpness,
    upscale,
    liveGrade: ctx.liveGrade,
    exposureMeter,
    volumetricFog: volumetricCtrl,
    froxelFog,
    godrays: godraysCtrl,
    dof: dofControls,
    chromaticAberration: caStrength,
    ssgi: ssgiPass,
    vxgi: vxgiPass,
    /** Live strength of the VXGI bounce (starts at `quality.vxgi.intensity`, default 1), or null when VXGI is off. */
    vxgiIntensity: vxgiPass ? vxgiPass.giIntensity : null,
    ssr: ssrPass,
    get raytracing() { return tracer; },
    /** The AO and sun-shadow terms multiplied into the scene pass: GTAO then ray-traced; contact then ray-traced. */
    lightingTerms: { ao: aoTerms, shadow: shadowTerms },
    setRayTracing,
    /** GTAO pass, or null when AO is off or SSGI supplies occlusion instead. */
    ao: aoPass,
    /** Screen-space contact shadow (`SSSNode`) pass (prepass or scene-depth fallback), or null when off. */
    contact: contactPass,
    /** Depth/normal prepass feeding GTAO and contact shadows, or null when neither runs. */
    prePass,
    /** World-space motion vector helper (non-null when TRAA/TAAU/motionBlur is active) for static/clipmap meshes. */
    worldVelocity,
    /** Active TRAA pass when `quality.aa === 'traa'`, else null. */
    traa: traaPass,
    /** Bloom pass when `quality.bloom` is enabled, else null. */
    bloom: bloomPass,
    /** Installs a loaded `.cube` 3D LUT texture live (pass null to revert to hourly LUTs). */
    setCustomLUT: customLut.set,
    /** The LUT slot: `activeTexture` and `size.value` hold the installed `.cube` LUT, if any. */
    customLut,
    /** Live Look-Dev diagnostic overlay (`'none'`, `'false-color'`, `'clipping'`), zero rebuilds. */
    setOverlay(mode) {
      const next = POST_OVERLAYS.includes(mode) ? mode : 'none';
      overlayMode = next;
      overlayIndex.value = next === 'false-color' ? 1 : (next === 'clipping' ? 2 : 0);
      return overlayMode;
    },
    get overlay() { return overlayMode; },
    /** The sun that contact shadows and shadow god rays were built for. */
    sun,
    render() {
      // Shared by the colour and shadow passes so a faded plant and its shadow drop out together
      // (see `fadeMask`). The dither only animates when temporal AA is there to resolve it.
      camera.updateMatrixWorld();
      ctx.fade.eye.value.setFromMatrixPosition(camera.matrixWorld);
      if (useTemporal) ctx.fade.frame.value = (ctx.fade.frame.value + 1) % FADE_FRAMES;
      if (aoCamera) {
        camera.matrixWorld.decompose(aoCamera.position, aoCamera.quaternion, aoCamera.scale);
        aoCamera.fov = camera.fov;
        aoCamera.aspect = camera.aspect;
        aoCamera.near = camera.near;
        aoCamera.far = camera.far;
        aoCamera.updateProjectionMatrix();
        aoCamera.updateMatrixWorld();
        near.value = camera.near;
        far.value = camera.far;
      }
      if (dofControls) {
        dofControls._near.value = camera.near;
        dofControls._far.value = camera.far;
      }
      if (froxelFog && froxelFog.supported) {
        froxelFog.update(renderer, camera, {
          sunDir: sky ? sky.sunDir : (sun ? sun.position : null),
          sunColor: sky ? sky.uniforms.sunColour.value : (sun ? sun.color : null),
          ambientColor: sky ? sky.uniforms.horizon.value : null,
        });
      }
      if (godraysCtrl && typeof godraysCtrl.update === 'function') {
        const dir = sky ? sky.sunDir : (sun ? sun.position.clone().normalize() : new THREE.Vector3(0, 1, 0));
        const col = sky ? sky.uniforms.sunColour.value : (sun ? sun.color : new THREE.Color('#ffffff'));
        const shown = sky ? sky.uniforms.sunShown.value : 1;
        godraysCtrl.update(camera, dir, col, shown);
      }
      if (mirror) mirror.update();
      if (worldVelocity) worldVelocity.update(camera);
      pipeline.render();
    },
    dispose() {
      disposeGraph([
        pipeline.outputNode, scenePass, scenePass.contextNode, prePass, aoPass, contactPass,
        vxgiPass, ssrDenoise, ssgiDenoise, exposureMeter.node,
        volumetricCtrl && volumetricCtrl.volPass, godraysCtrl && godraysCtrl.godraysNode,
      ]);
      exposureMeter.dispose();
      for (const tex of ownedTextures) tex.dispose();
      ownedTextures.length = 0;
      customLut.dispose();
      pipeline.dispose && pipeline.dispose();
    },
  };
}
