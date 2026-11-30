// Unit tests for the kit fixes (docs/superpowers/specs/2026-11-30-kit-fixes-design.md). No GPU: these
// assert on node-graph structure; the measured proofs are in tests/render/kitfixes.test.mjs.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { texture, vec4, float } from 'three/tsl';
import {
  createGodraysEffect,
} from '../src/index.js';

function makeStubRenderer({ webgpu = true } = {}) {
  return {
    contextNode: null,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    shadowMap: { enabled: true },
    backend: webgpu
      ? { isWebGPUBackend: true, device: { createComputePipeline() {}, limits: {} } }
      : { isWebGPUBackend: false },
    domElement: { width: 1280, height: 720 },
    info: { render: {}, memory: {} },
    getDrawingBufferSize(v) { return v.set(1280, 720); },
    hasInitialized: () => false,
  };
}

describe('raymarched god rays', () => {
  it('god ray wrapper keeps live strength and tint uniforms', () => {
    const light = new THREE.DirectionalLight('#ffaa66'); light.castShadow = true;
    const camera = new THREE.PerspectiveCamera();
    const depth = texture(new THREE.DepthTexture(4, 4));
    const fx = createGodraysEffect({ colourNode: vec4(0, 0, 0, 1), depthNode: depth, camera, light, config: { strength: 0.65 } });
    expect(fx.node).toBeTruthy();
    expect(fx.godraysNode).toBeTruthy();
    expect(fx.strength.value).toBe(0.65);
    expect(fx.tint.value.getHexString()).toBe('ffaa66');
  });
});
