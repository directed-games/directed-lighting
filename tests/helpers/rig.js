// Test-only helper: builds the whole rig in Node with a stub renderer (no GPU).
import * as THREE from 'three/webgpu';
import { createDirectedLighting } from '../../src/rig.js';

export function makeTestRig({
  scene = new THREE.Scene(),
  far = 2000,
  rendererToneMapping = THREE.NoToneMapping,
  rendererExposure = 1,
  environment = null,
  query = null,
  // A renderer set up as INTEGRATION.md step 1 says; pass false to model one without shadow maps.
  shadowMapEnabled = true,
  // WebGPU device limits, as renderer.backend.device.limits; null models Node (no device to read).
  deviceLimits = null,
  ...options
} = {}) {
  const renderer = {
    contextNode: null,
    toneMapping: rendererToneMapping,
    toneMappingExposure: rendererExposure,
    shadowMap: { enabled: shadowMapEnabled },
    ...(deviceLimits ? { backend: { isWebGPUBackend: true, device: { limits: deviceLimits } } } : {}),
    domElement: { width: 1280, height: 720 },
    info: { render: {}, memory: {} },
    getDrawingBufferSize(v) { return v.set(1280, 720); },
    hasInitialized: () => false,
  };
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, far);
  let env = environment;
  if (!env) {
    env = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    env.needsUpdate = true;
  }
  const rig = createDirectedLighting(renderer, scene, camera, { ...options, query, environment: env });
  return { rig, renderer, scene, camera };
}
