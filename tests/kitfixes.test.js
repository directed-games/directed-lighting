// Unit tests for the kit fixes (docs/superpowers/specs/2026-11-30-kit-fixes-design.md). No GPU: these
// assert on node-graph structure; the measured proofs are in tests/render/kitfixes.test.mjs.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { texture, vec4, float } from 'three/tsl';
import {
  createGodraysEffect,
  createPost,
  QUALITY_PRESETS,
  SETTINGS,
  withSettings,
  stackTextures,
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

describe('combined lighting context', () => {
  const tracer = () => ({ aoNode: () => float(0.5), shadowNode: () => float(0.25) });
  const build = (quality, extra = {}) => {
    const sun = new THREE.DirectionalLight(); sun.castShadow = true;
    return createPost(makeStubRenderer(), new THREE.Scene(), new THREE.PerspectiveCamera(50, 1, 0.1, 500), quality, { sun, ...extra });
  };

  it('composes ray tracing with GTAO and contact shadows without nesting', () => {
    const post = build(QUALITY_PRESETS.high, { occlusion: new THREE.Scene(), raytracing: tracer() });
    expect(post.lightingTerms.ao).toHaveLength(2);
    expect(post.lightingTerms.shadow).toHaveLength(2);
    const ctx = post.scenePass.contextNode;
    expect(ctx.isContextNode).toBe(true);
    expect(ctx.node).toBeNull();
    expect(typeof ctx.value.getAO).toBe('function');
    expect(typeof ctx.value.getShadow).toBe('function');
    post.dispose();
  });

  it('installs the tracer alone when no AO or contact pass runs', () => {
    const post = build(QUALITY_PRESETS.low, { raytracing: tracer() });
    expect(post.lightingTerms.ao).toHaveLength(1);
    expect(post.lightingTerms.shadow).toHaveLength(1);
    expect(post.scenePass.contextNode.isContextNode).toBe(true);
    post.dispose();
  });

  it('adds a late tracer once and removes it again', () => {
    const post = build(QUALITY_PRESETS.high, { occlusion: new THREE.Scene() });
    expect(post.lightingTerms.ao).toHaveLength(1);
    const t = tracer();
    post.setRayTracing(t); post.setRayTracing(t);
    expect(post.lightingTerms.ao).toHaveLength(2);
    expect(post.lightingTerms.shadow).toHaveLength(2);
    post.setRayTracing(null);
    expect(post.lightingTerms.ao).toHaveLength(1);
    expect(post.lightingTerms.shadow).toHaveLength(1);
    post.dispose();
  });

  it('leaves transparent materials unoccluded', () => {
    const post = build(QUALITY_PRESETS.low, { raytracing: tracer() });
    const input = float(1);
    expect(post.scenePass.contextNode.value.getAO(input, { material: { transparent: true } })).toBe(input);
    post.dispose();
  });
});

describe('VXGI composite', () => {
  it('keeps GTAO running under VXGI and holds VXGI presets near unit intensity', () => {
    const { quality } = withSettings(QUALITY_PRESETS.high, new URLSearchParams('g.vxgi=64-voxels'));
    const post = createPost(makeStubRenderer(), new THREE.Scene(), new THREE.PerspectiveCamera(50, 1, 0.1, 500), quality, { occlusion: new THREE.Scene() });
    expect(post.vxgi).not.toBeNull();
    expect(post.ao).not.toBeNull();
    post.dispose();
    for (const [, patch] of SETTINGS.find((s) => s.key === 'vxgi').options) {
      if (patch.vxgi) expect(patch.vxgi.intensity).toBeLessThanOrEqual(1.1);
    }
  });
});

describe('stackTextures', () => {
  const tex = (size, fill, colorSpace = THREE.NoColorSpace) => {
    const t = new THREE.DataTexture(new Uint8Array(size * size * 4).fill(fill), size, size);
    t.colorSpace = colorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
    return t;
  };
  it('stacks matching textures in order', () => {
    const arr = stackTextures([tex(4, 10), tex(4, 200)], 'pair');
    expect(arr.isDataArrayTexture).toBe(true);
    expect(arr.name).toBe('pair');
    expect(arr.image.width).toBe(4);
    expect(arr.image.depth).toBe(2);
    expect(arr.image.data[0]).toBe(10);
    expect(arr.image.data[4 * 4 * 4]).toBe(200);
    expect(arr.wrapS).toBe(THREE.RepeatWrapping);
    expect(arr.anisotropy).toBe(4);
  });
  it('returns null for mismatched size, colour space, compressed input, or an empty list', () => {
    expect(stackTextures([tex(4, 1), tex(8, 1)])).toBeNull();
    expect(stackTextures([tex(4, 1), tex(4, 1, THREE.SRGBColorSpace)])).toBeNull();
    expect(stackTextures([new THREE.CompressedTexture([], 4, 4), tex(4, 1)])).toBeNull();
    expect(stackTextures([])).toBeNull();
  });
});
