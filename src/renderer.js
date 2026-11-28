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

/** Caps requested device limits to what the GPU adapter supports ({} when WebGPU is unavailable). */
export async function queryAdapterLimits(desired = DEFAULT_LIMITS, powerPreference = 'high-performance') {
  try {
    const adapter = typeof navigator !== 'undefined' && navigator.gpu
      ? await navigator.gpu.requestAdapter({ powerPreference, featureLevel: 'compatibility' })
      : null;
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

/** Whether compute shaders are available on an initialized WebGPURenderer. */
export function hasCompute(renderer) {
  const backend = renderer && renderer.backend;
  return !!(backend && backend.isWebGPUBackend && backend.device && typeof backend.device.createComputePipeline === 'function');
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

  return { renderer, backend: name, compute: hasCompute(renderer), limits };
}
