// Unit tests for the kit fixes (docs/superpowers/specs/2026-11-30-kit-fixes-design.md). No GPU: these
// assert on node-graph structure; the measured proofs are in tests/render/kitfixes.test.mjs.
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { texture, vec4, float } from 'three/tsl';
import {
  createGodraysEffect,
  createPost,
  QUALITY_PRESETS,
  SETTINGS,
  withSettings,
  stackTextures,
  createLayeredSurfaceMaterial,
  makeVariationTexture,
  createLightingContext,
  inspectMaterials,
  createRayTracedLighting,
  createSpotLightPool,
  createSpotLightController,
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

describe('raymarched god rays follow the sun', () => {
  const make = (extra = {}) => {
    const light = new THREE.DirectionalLight('#ffaa66', 3); light.castShadow = true;
    const camera = new THREE.PerspectiveCamera();
    const fx = createGodraysEffect({ colourNode: vec4(0, 0, 0, 1), depthNode: texture(new THREE.DepthTexture(4, 4)), camera, light, ...extra });
    return { fx, light, camera, dir: new THREE.Vector3(0, 1, 0) };
  };
  it('takes the sun colour passed each frame as its tint', () => {
    const { fx, camera, dir } = make();
    fx.update(camera, dir, new THREE.Color('#8090ff'), 1);
    expect(fx.tint.value.getHexString()).toBe('8090ff');
  });
  it('keeps an explicit colour instead of following the sun', () => {
    const { fx, camera, dir } = make({ colour: '#ff0000' });
    fx.update(camera, dir, new THREE.Color('#8090ff'), 1);
    expect(fx.tint.value.getHexString()).toBe('ff0000');
  });
  it('fades with the light intensity and vanishes when the sun is not shown', () => {
    const { fx, light, camera, dir } = make({ config: { fullIntensity: 3 } });
    fx.update(camera, dir, null, 1);
    expect(fx.gain.value).toBe(1);
    light.intensity = 0.3;
    fx.update(camera, dir, null, 1);
    expect(fx.gain.value).toBeCloseTo(0.1);
    light.intensity = 30;
    fx.update(camera, dir, null, 1);
    expect(fx.gain.value).toBe(1);
    fx.update(camera, dir, null, 0);
    expect(fx.gain.value).toBe(0);
  });
});

describe('ray tracer standalone context', () => {
  it('refuses a baseContext, naming the way to combine with the kit\'s AO', async () => {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    const rt = await createRayTracedLighting(scene, {});
    expect(() => rt.createContextNode({ sun: null, baseContext: {} })).toThrow(/post\.setRayTracing/);
    expect(rt.createContextNode({ sun: null })).toBeTruthy();
    rt.dispose();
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

  it('does not rebuild the context when the same tracer is set again', () => {
    const post = build(QUALITY_PRESETS.high, { occlusion: new THREE.Scene() });
    const t = tracer();
    post.setRayTracing(t);
    const ctx = post.scenePass.contextNode, version = post.scenePass.version;
    post.setRayTracing(t);
    expect(post.scenePass.contextNode).toBe(ctx);
    expect(post.scenePass.version).toBe(version);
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

describe('VXGI bounce intensity', () => {
  const make = (quality, extra = {}) => createPost(makeStubRenderer(), new THREE.Scene(), new THREE.PerspectiveCamera(50, 1, 0.1, 500), quality, extra);
  const vx = () => withSettings(QUALITY_PRESETS.high, new URLSearchParams('g.vxgi=64-voxels')).quality;

  it('is a live uniform on the post controller, starting at the preset value', () => {
    const post = make(vx());
    expect(post.vxgiIntensity.value).toBe(1);
    expect(post.vxgiIntensity).toBe(post.vxgi.giIntensity);
    post.vxgiIntensity.value = 0.5;
    expect(post.vxgi.giIntensity.value).toBe(0.5);
    post.dispose();
  });
  it('starts at the intensity the quality object asks for', () => {
    const post = make({ ...vx(), vxgi: { resolution: 64, coneCount: 3, intensity: 0.6 } });
    expect(post.vxgiIntensity.value).toBe(0.6);
    post.dispose();
  });
  it('is null when VXGI is off', () => {
    const post = make(QUALITY_PRESETS.high);
    expect(post.vxgiIntensity).toBeNull();
    post.dispose();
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

describe('layered surface texture arrays', () => {
  const tex = (size) => new THREE.DataTexture(new Uint8Array(size * size * 4).fill(128), size, size);
  const layer = (size) => ({ albedo: tex(size), normal: tex(size), ormh: tex(size) });
  const reads = (m) => {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
    return inspectMaterials(scene).materials[0].customNodeTextures;
  };
  const build = (layerA, layerB) => createLayeredSurfaceMaterial({ layerA, layerB, variation: makeVariationTexture(32), quality: { parallax: 4, tilingBreak: true }, context: createLightingContext() });

  it('spends three fewer samplers when both layers match', () => {
    expect(reads(build(layer(8), layer(16))) - reads(build(layer(8), layer(8)))).toBe(3);
  });
  it('shares one array between materials built from the same layers', () => {
    const a = layer(8), b = layer(8);
    const first = build(a, b).userData.stacked, second = build(a, b).userData.stacked;
    expect(first.albedo.isDataArrayTexture).toBe(true);
    expect(second.albedo).toBe(first.albedo);
    expect(second.normal).toBe(first.normal);
    expect(second.ormh).toBe(first.ormh);
  });
  it('falls back to separate reads when the layers differ in size', () => {
    expect(build(layer(8), layer(16)).userData.stacked).toEqual({ albedo: null, normal: null, ormh: null });
  });
  it('builds with the same texture in both layers and stacks nothing', () => {
    const a = layer(8);
    const m = build(a, a);
    expect(m.colorNode).toBeTruthy();
    expect(m.userData.stacked).toEqual({ albedo: null, normal: null, ormh: null });
  });
  it('keeps the path tracer stand-in on the original texture', () => {
    const a = layer(8);
    expect(build(a, layer(8)).userData.trace.map).toBe(a.albedo);
  });
});

describe('stackTextures refuses what it cannot reproduce', () => {
  const tex = (size = 4, fill = 128) => {
    const t = new THREE.DataTexture(new Uint8Array(size * size * 4).fill(fill), size, size);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  const withProp = (key, value) => { const t = tex(); t[key] = value; return t; };
  it('returns null when the layers differ in wrapping, filtering, mip generation or premultiply', () => {
    expect(stackTextures([tex(), withProp('wrapS', THREE.ClampToEdgeWrapping)])).toBeNull();
    expect(stackTextures([tex(), withProp('wrapT', THREE.MirroredRepeatWrapping)])).toBeNull();
    expect(stackTextures([tex(), withProp('minFilter', THREE.LinearFilter)])).toBeNull();
    expect(stackTextures([tex(), withProp('magFilter', THREE.LinearFilter)])).toBeNull();
    expect(stackTextures([tex(), withProp('generateMipmaps', true)])).toBeNull();
    expect(stackTextures([tex(), withProp('premultiplyAlpha', true)])).toBeNull();
  });
  it('returns null for a texture that carries its own mip chain', () => {
    expect(stackTextures([tex(), withProp('mipmaps', [{ data: new Uint8Array(16), width: 2, height: 2 }])])).toBeNull();
  });
  it('returns null for 3D and array sources', () => {
    const vol = () => new THREE.Data3DTexture(new Uint8Array(4 * 4 * 4 * 4), 4, 4, 4);
    expect(stackTextures([vol(), vol()])).toBeNull();
    const arr = () => new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 2 * 4), 4, 4, 2);
    expect(stackTextures([arr(), arr()])).toBeNull();
  });
  describe('image sources', () => {
    // A 2D canvas stores premultiplied 8-bit colour, so reading an image back through one destroys
    // RGB wherever alpha is low. ORMH maps keep height in alpha.
    const imageTexture = (alpha) => {
      const t = new THREE.Texture({ width: 2, height: 2, readback: new Uint8ClampedArray([200, 100, 50, alpha, 200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255]) });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    };
    const stubCanvas = () => vi.stubGlobal('OffscreenCanvas', class {
      getContext() { let img; return { drawImage(i) { img = i; }, getImageData: () => ({ data: img.readback }) }; }
    });
    it('stacks opaque images', () => {
      stubCanvas();
      const arr = stackTextures([imageTexture(255), imageTexture(255)]);
      vi.unstubAllGlobals();
      expect(arr.isDataArrayTexture).toBe(true);
      expect(arr.image.data[0]).toBe(200);
    });
    it('returns null for an image with any alpha below 255', () => {
      stubCanvas();
      const arr = stackTextures([imageTexture(255), imageTexture(8)]);
      vi.unstubAllGlobals();
      expect(arr).toBeNull();
    });
  });
});

describe('layered surface stacking guards', () => {
  it('does not stack compressed layers whose colour spaces differ', () => {
    const comp = (colorSpace) => {
      const t = new THREE.CompressedTexture([{ data: new Uint8Array(16), width: 4, height: 4 }], 4, 4, THREE.RGBA_S3TC_DXT5_Format);
      t.colorSpace = colorSpace;
      return t;
    };
    const plain = () => new THREE.DataTexture(new Uint8Array(64).fill(128), 4, 4);
    const m = createLayeredSurfaceMaterial({
      layerA: { albedo: comp(THREE.SRGBColorSpace), normal: plain(), ormh: plain() },
      layerB: { albedo: comp(THREE.NoColorSpace), normal: plain(), ormh: plain() },
      variation: makeVariationTexture(32), context: createLightingContext(),
    });
    expect(m.userData.stacked.albedo).toBeNull();
    expect(m.userData.stacked.normal.isDataArrayTexture).toBe(true);
  });
  it('releases a shared array only with the last material that uses it', () => {
    const tex = () => new THREE.DataTexture(new Uint8Array(64).fill(128), 4, 4);
    const a = { albedo: tex(), normal: tex(), ormh: tex() }, b = { albedo: tex(), normal: tex(), ormh: tex() };
    const build = () => createLayeredSurfaceMaterial({ layerA: a, layerB: b, variation: makeVariationTexture(32), context: createLightingContext() });
    const m1 = build(), m2 = build();
    const array = m1.userData.stacked.albedo;
    const gone = vi.fn(); array.addEventListener('dispose', gone);
    m1.dispose(); m1.dispose();
    expect(gone).not.toHaveBeenCalled();
    m2.dispose();
    expect(gone).toHaveBeenCalledTimes(1);
    expect(build().userData.stacked.albedo).not.toBe(array);
  });
});

describe('idle spotlight pool shadow pause', () => {
  it('pauses shadow.autoUpdate while a pooled shadowed spot is inactive and resumes when lit', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const pool = createSpotLightPool(scene, { count: 2, shadowCount: 1 });
    expect(pool[0].castShadow).toBe(true);
    expect(pool[0].shadow.autoUpdate).toBe(false);
    expect(pool[0].shadow.needsUpdate).toBe(true);

    const sources = [];
    const ctrl = createSpotLightController({ pool, sources, fade: 0, context: createLightingContext() });
    ctrl.update(camera, 0.016, 1);
    expect(pool[0].intensity).toBe(0);
    expect(pool[0].shadow.autoUpdate).toBe(false);

    sources.push({ at: new THREE.Vector3(0, 4, 0), target: new THREE.Vector3(0, 0, 0), colour: new THREE.Color('#fff'), strength: 5, reach: 20, shadow: true });
    ctrl.update(camera, 0.016, 1);
    expect(pool[0].intensity).toBeGreaterThan(0);
    expect(pool[0].shadow.autoUpdate).toBe(true);

    sources.length = 0;
    ctrl.update(camera, 0.016, 1);
    expect(pool[0].intensity).toBe(0);
    expect(pool[0].shadow.autoUpdate).toBe(false);
  });
});
