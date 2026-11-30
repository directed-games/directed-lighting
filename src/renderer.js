// WebGPU renderer bootstrap with adapter-capped device limits.
// Requests higher limits than WebGPU defaults (e.g. 48 sampled textures per stage where supported)
// while clamping each limit to what the machine's adapter actually offers so initialization never fails.
import * as THREE from 'three/webgpu';

export class UnsupportedRendererError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnsupportedRendererError';
  }
}

export const DEFAULT_LIMITS = {
  maxSampledTexturesPerShaderStage: 48,
  maxTextureDimension2D: 16384,
  maxTextureArrayLayers: 2048,
  maxBufferSize: 2147483648,
  maxStorageBufferBindingSize: 2147483644,
  // The scene pass writes up to six half-float G-buffer targets (output, velocity, reflect, normal,
  // diffuseColor, metalrough) = 48 bytes per sample; WebGPU's default limit is 32.
  maxColorAttachmentBytesPerSample: 64,
};

export const OPTIONAL_FEATURES = [
  'rg11b10ufloat-renderable',
  'shader-f16',
  'timestamp-query',
  'float32-filterable',
  'subgroups',
];

async function requestAdapterSafe(powerPreference = 'high-performance') {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  try {
    const core = await navigator.gpu.requestAdapter({ powerPreference });
    if (core) return core;
  } catch { /* fall through to compatibility */ }
  try {
    return await navigator.gpu.requestAdapter({ powerPreference, featureLevel: 'compatibility' });
  } catch {
    return null;
  }
}

/** Caps requested device limits to what the GPU adapter supports ({} when WebGPU is unavailable). */
export async function queryAdapterLimits(desired = DEFAULT_LIMITS, powerPreference = 'high-performance') {
  try {
    const adapter = await requestAdapterSafe(powerPreference);
    if (!adapter) return {};
    const out = {};
    for (const [name, most] of Object.entries(desired)) {
      if (adapter.limits[name] !== undefined) out[name] = Math.min(most, adapter.limits[name]);
    }
    return out;
  } catch {
    return {};
  }
}

/** Returns the subset of optional WebGPU features supported by the current adapter. */
export async function queryAdapterFeatures(candidates = OPTIONAL_FEATURES, powerPreference = 'high-performance') {
  try {
    const adapter = await requestAdapterSafe(powerPreference);
    if (!adapter || !adapter.features) return [];
    return candidates.filter((f) => adapter.features.has(f));
  } catch {
    return [];
  }
}

/** Whether compute shaders are available on an initialized WebGPURenderer. */
export function hasCompute(renderer) {
  const backend = renderer && renderer.backend;
  return !!(backend && backend.isWebGPUBackend && backend.device && typeof backend.device.createComputePipeline === 'function');
}

/**
 * Recommends a scalability preset (`'ultra' | 'high' | 'medium' | 'low'`) from live backend capabilities,
 * WebGPU device limits, optional features, and display pixel ratio.
 */
export function detectTier(renderer, {
  limits = null,
  features = null,
  devicePixelRatio = (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
} = {}) {
  const isWebGPU = !!(renderer && renderer.backend && renderer.backend.isWebGPUBackend);
  const device = isWebGPU ? renderer.backend.device : null;
  const resolvedLimits = limits || (device && device.limits) || {};
  const featureSet = new Set(
    features
      ? [...features]
      : (device && device.features ? [...device.features] : []),
  );
  const maxStorage = resolvedLimits.maxStorageBufferBindingSize ?? 0;
  const maxColorBytes = resolvedLimits.maxColorAttachmentBytesPerSample ?? 32;
  const reasons = [];

  if (!isWebGPU) {
    const mobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    if (mobile) {
      reasons.push('webgl2-backend', 'mobile-ua');
      return { tier: 'low', backend: 'webgl2', compute: false, reasons, features: [...featureSet], limits: resolvedLimits };
    }
    reasons.push('webgl2-backend');
    return { tier: 'medium', backend: 'webgl2', compute: false, reasons, features: [...featureSet], limits: resolvedLimits };
  }

  const compute = hasCompute(renderer);
  const mobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  if (mobile || !compute || (maxStorage > 0 && maxStorage <= 134217728)) {
    reasons.push(mobile ? 'mobile-webgpu' : 'constrained-storage-buffer');
    return { tier: mobile ? 'low' : 'medium', backend: 'webgpu', compute, reasons, features: [...featureSet], limits: resolvedLimits };
  }

  // Discrete desktop / Apple Silicon M-series GPUs typically expose >= 1 GB maxStorageBufferBindingSize
  // and >= 64 bytes/sample color attachments.
  if (maxStorage >= 1073741824 && maxColorBytes >= 64) {
    reasons.push('webgpu-compute', 'high-storage-limit', 'wide-mrt');
    if (featureSet.has('rg11b10ufloat-renderable')) reasons.push('rg11b10ufloat');
    if (featureSet.has('shader-f16')) reasons.push('shader-f16');
    return { tier: 'ultra', backend: 'webgpu', compute, reasons, features: [...featureSet], limits: resolvedLimits };
  }

  reasons.push('webgpu-standard', `dpr-${devicePixelRatio}`);
  return { tier: 'high', backend: 'webgpu', compute, reasons, features: [...featureSet], limits: resolvedLimits };
}

/**
 * Creates and initializes a Three.js WebGPURenderer configured for the lighting pipeline.
 * Returns `{ renderer, backend: 'webgpu' | 'webgl2', compute, limits }`.
 */
export async function createRenderer({
  canvas = undefined,
  antialias = true,
  powerPreference = 'high-performance',
  allowWebGL = false,
  backend = 'auto',
  timestamps = false,
  limits: desiredLimits = DEFAULT_LIMITS,
  toneMapping = THREE.ACESFilmicToneMapping,
  toneMappingExposure = 1.0,
  shadowMapType = THREE.PCFShadowMap,
  unsupportedMessage = 'WebGPU is required and was not provided by this browser or graphics driver.',
} = {}) {
  const forceWebGL = backend === 'webgl' && allowWebGL;
  let renderer;
  try {
    const requiredLimits = forceWebGL ? {} : await queryAdapterLimits(desiredLimits, powerPreference);
    renderer = new THREE.WebGPURenderer({
      ...(canvas ? { canvas } : {}),
      antialias,
      powerPreference,
      forceWebGL,
      trackTimestamp: timestamps,
      requiredLimits,
    });
    await renderer.init();
  } catch (error) {
    if (renderer) renderer.dispose();
    throw new UnsupportedRendererError(String((error && error.message) || error));
  }

  const name = renderer.backend && renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
  if (name !== 'webgpu' && !allowWebGL) {
    renderer.dispose();
    throw new UnsupportedRendererError(unsupportedMessage);
  }

  renderer.toneMapping = toneMapping;
  renderer.toneMappingExposure = toneMappingExposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = shadowMapType;

  const device = name === 'webgpu' ? renderer.backend.device : null;
  const limits = device
    ? Object.fromEntries(Object.keys(desiredLimits).map((k) => [k, device.limits[k]]))
    : null;
  const features = device && device.features ? [...device.features] : [];
  const tierInfo = detectTier(renderer, { limits, features });

  return { renderer, backend: name, compute: hasCompute(renderer), limits, features, tier: tierInfo.tier };
}
