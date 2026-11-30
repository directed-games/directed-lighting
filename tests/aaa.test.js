import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { vec3, float } from 'three/tsl';
import {
  createLightingContext,
  detectTier,
  prewarmPipelines,
  createStaticBundle,
  PHOTOMETRIC_REFS,
  ev100FromCamera,
  exposureFromEV100,
  ev100FromExposure,
  illuminanceFromEV100,
  lumensToCandela,
  candelaToLumens,
  createPreExposure,
  parseIESLM63,
  enableDynamicLighting,
  createAutoExposure,
  createProbeGrid,
  createReflectionProbe,
  createReflectionProbeManager,
  createLightingVolumes,
  createSky,
  PHYSICAL_SKY_DEFAULTS,
  createVolumetricLightBeam,
  createFroxelVolumetricFog,
  createDebugViewController,
  createCalibrationRig,
  arriFalseColorNode,
  channelClippingNode,
  DEBUG_VIEWS,
  POST_OVERLAYS,
  createPost,
  POST,
  QUALITY_PRESETS,
  SETTINGS,
  withSettings,
  LOOK_THEMES,
  LOOK_THEME_IDS,
  validateLookPreset,
  serializeLook,
  applyLookPreset,
  createDirectedLighting,
  specularOcclusion,
  horizonFade,
  softenShadowTerminator,
  createStylizedMaterial,
  STYLIZED_DEFAULTS,
} from '../src/index.js';
import { makeTestRig } from './helpers/rig.js';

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

function makeIES(horizontalAngles, verticalAngles, candelaRows) {
  return [
    'IESNA:LM-63-2019',
    '[TEST] Unit Test Luminaire',
    '[MANUFAC] Directed Lighting',
    'TILT=NONE',
    `1 1000 1.0 ${verticalAngles.length} ${horizontalAngles.length} 1 2 0.1 0.1 0.1`,
    '1.0 1.0 15.0',
    verticalAngles.join(' '),
    horizontalAngles.join(' '),
    ...candelaRows.map((row) => row.join(' ')),
  ].join('\n');
}

describe('photometric EV100 & pre-exposure pipeline', () => {
  it('computes Sunny 16 EV100 and round-trips exposure <-> EV100', () => {
    const sunny16 = ev100FromCamera({ aperture: 16, shutter: 1 / 125, iso: 100 });
    expect(sunny16).toBeCloseTo(14.966, 2);
    const H = exposureFromEV100(sunny16);
    expect(ev100FromExposure(H)).toBeCloseTo(sunny16, 6);
    expect(illuminanceFromEV100(sunny16)).toBeGreaterThan(75000);
    expect(candelaToLumens(lumensToCandela(1700))).toBeCloseTo(1700, 6);
  });

  it('keeps 120,000 lx noon sun and 0.25 lx full moon centered safely in FP16', () => {
    const pre = createPreExposure({ mode: 'physical', ev100: PHOTOMETRIC_REFS.sunny16EV100 });
    const sunScaled = pre.scaleIntensity(120000);
    expect(sunScaled).toBeGreaterThan(2.5);
    expect(sunScaled).toBeLessThan(5.0);

    pre.setEV100(PHOTOMETRIC_REFS.moonlitEV100, { cut: true });
    expect(pre.wasCut).toBe(true);
    expect(pre.residualExposure).toBeCloseTo(1.0, 6);
    const moonScaled = pre.scaleIntensity(0.25);
    expect(moonScaled).toBeGreaterThan(1.0);
    expect(moonScaled).toBeLessThan(3.0);

    pre.setMode('artistic');
    expect(pre.preExposure).toBe(1);
    expect(pre.scaleIntensity(5)).toBe(5);
  });
});

describe('ANSI/IES LM-63 Type C symmetry parser', () => {
  it('parses axial (0°), quadrant (90°), bilateral (180°), and asymmetric (360°) profiles', () => {
    const vAngles = [0, 30, 60, 90];

    const axial = parseIESLM63(makeIES([0], vAngles, [[1000, 800, 300, 0]]));
    expect(axial.symmetry).toBe('axial');
    expect(axial.maxCandela).toBe(1000);
    expect(axial.sample(0, 123)).toBeCloseTo(1, 4);
    expect(axial.sample(120, 0)).toBe(0); // above 90° vertical cutoff
    expect(axial.texture1D.image.width).toBe(180);
    expect(axial.texture2D.image.height).toBe(64);
    axial.dispose();

    const quad = parseIESLM63(makeIES([0, 90], vAngles, [
      [1000, 900, 400, 0],
      [1000, 300, 100, 0],
    ]));
    expect(quad.symmetry).toBe('quadrant');
    expect(quad.sample(30, 0)).toBeCloseTo(quad.sample(30, 180), 4);
    expect(quad.sample(30, 90)).toBeCloseTo(quad.sample(30, 270), 4);
    expect(quad.sample(30, 0)).toBeGreaterThan(quad.sample(30, 90));
    quad.dispose();

    const bilat = parseIESLM63(makeIES([0, 90, 180], vAngles, [
      [1000, 1000, 600, 0],
      [1000, 500, 200, 0],
      [1000, 100, 50, 0],
    ]));
    expect(bilat.symmetry).toBe('bilateral');
    expect(bilat.sample(30, 90)).toBeCloseTo(bilat.sample(30, 270), 4);
    expect(bilat.sample(30, 0)).toBeGreaterThan(bilat.sample(30, 180));
    bilat.dispose();

    const asym = parseIESLM63(makeIES([0, 90, 180, 270, 360], vAngles, [
      [1000, 1000, 500, 0],
      [1000, 600, 300, 0],
      [1000, 200, 100, 0],
      [1000, 800, 400, 0],
      [1000, 1000, 500, 0],
    ]));
    expect(asym.symmetry).toBe('asymmetric');
    expect(asym.sample(30, 270)).toBeGreaterThan(asym.sample(30, 90));
    asym.dispose();
  });

  it('attaches DynamicLighting cleanly to a renderer', () => {
    const r = {};
    const dl = enableDynamicLighting(r);
    expect(r.lighting).toBe(dl);
  });
});

describe('hardware tier detection, async pre-warming & static render bundles', () => {
  it('classifies ultra, high, medium (WebGL 2), and constrained WebGPU tiers', () => {
    const webgpuUltra = {
      backend: {
        isWebGPUBackend: true,
        device: {
          createComputePipeline() {},
          limits: { maxStorageBufferBindingSize: 2147483644, maxColorAttachmentBytesPerSample: 64 },
          features: new Set(['rg11b10ufloat-renderable', 'shader-f16']),
        },
      },
    };
    const ultra = detectTier(webgpuUltra);
    expect(ultra.tier).toBe('ultra');
    expect(ultra.backend).toBe('webgpu');
    expect(ultra.compute).toBe(true);

    const webgpuHigh = {
      backend: {
        isWebGPUBackend: true,
        device: {
          createComputePipeline() {},
          limits: { maxStorageBufferBindingSize: 536870912, maxColorAttachmentBytesPerSample: 32 },
          features: new Set(),
        },
      },
    };
    expect(detectTier(webgpuHigh).tier).toBe('high');

    const webgl2 = { backend: { isWebGPUBackend: false } };
    expect(detectTier(webgl2).tier).toBe('medium');
    expect(detectTier(webgl2).backend).toBe('webgl2');
  });

  it('prewarms render and compute pipelines asynchronously', async () => {
    const compileAsync = vi.fn(async () => {});
    const compileComputeAsync = vi.fn(async () => {});
    const renderer = {
      backend: { isWebGPUBackend: true },
      compileAsync,
      compileComputeAsync,
    };
    const res = await prewarmPipelines(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      computeNodes: [{ id: 'c1' }, { id: 'c2' }],
    });
    expect(res.renderCompiled).toBe(true);
    expect(res.computeCompiled).toBe(2);
    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(compileComputeAsync).toHaveBeenCalledTimes(1);
  });

  it('creates a BundleGroup static batcher', () => {
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
    const sb = createStaticBundle([m1]);
    expect(sb.isBundleGroup).toBe(true);
    expect(sb.count).toBe(1);
    sb.add(m2);
    expect(sb.count).toBe(2);
    sb.dispose();
  });
});

describe('spatial volume framework & reflection probe volumes', () => {
  it('blends global baseline + priority-sorted local Box3/Sphere volumes with liveGrade & falloff modes', () => {
    const volumes = createLightingVolumes({
      zones: [
        {
          id: 'global-base',
          isGlobal: true,
          priority: 0,
          exposure: 1.0,
          fogDensityScale: 1.0,
          bloomGain: 1.0,
          liveGrade: { temperature: 0, saturation: 1.0, shadowsTint: '#ffffff' },
        },
        {
          id: 'interior-vault',
          box: new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 6, 5)),
          blendDistance: 4,
          falloffMode: 'linear',
          priority: 10,
          exposure: 1.5,
          fogDensityScale: 0.4,
          bloomGain: 1.4,
          liveGrade: { temperature: -0.4, saturation: 0.8, shadowsTint: '#80a0ff' },
        },
      ],
    });

    const inside = volumes.sample({ x: 0, y: 2, z: 0 });
    expect(inside.exposure).toBeCloseTo(1.5, 4);
    expect(inside.fogDensityScale).toBeCloseTo(0.4, 4);
    expect(inside.bloomGain).toBeCloseTo(1.4, 4);
    expect(inside.liveGrade.temperature).toBeCloseTo(-0.4, 4);

    // Exactly halfway through the 4m linear blend band (x = 7 -> outsideDist = 2 -> w = 0.5)
    const half = volumes.sample({ x: 7, y: 2, z: 0 });
    expect(half.exposure).toBeCloseTo(1.25, 4);
    expect(half.liveGrade.temperature).toBeCloseTo(-0.2, 4);

    volumes.setWeight('interior-vault', 0);
    const muted = volumes.sample({ x: 0, y: 2, z: 0 });
    expect(muted.exposure).toBeCloseTo(1.0, 4);
  });

  it('selects top-2 overlapping reflection probes by priority + fallback weight and falls back to LightProbeGridWebGL', () => {
    const p1 = createReflectionProbe({ id: 'hall', boxMin: [-10, 0, -10], boxMax: [10, 6, 10], priority: 1, blendDistance: 2 });
    const p2 = createReflectionProbe({ id: 'alcove', boxMin: [-3, 0, -3], boxMax: [3, 4, 3], priority: 5, blendDistance: 2 });
    const mgr = createReflectionProbeManager({ probes: [p1, p2] });

    const inAlcove = mgr.selectAt({ x: 0, y: 2, z: 0 });
    expect(inAlcove.primary).toBe(p2);
    expect(inAlcove.primaryWeight).toBeCloseTo(1, 4);
    expect(inAlcove.fallbackWeight).toBeCloseTo(0, 4);

    const edge = mgr.selectAt({ x: 4, y: 2, z: 0 }); // 1m outside alcove (w=0.5), inside hall (w=1.0)
    expect(edge.primary).toBe(p2);
    expect(edge.secondary).toBe(p1);
    expect(edge.primaryWeight).toBeCloseTo(0.5, 4);
    expect(edge.secondaryWeight).toBeCloseTo(0.5, 4);
    expect(edge.fallbackWeight).toBeCloseTo(0, 4);

    const outside = mgr.selectAt({ x: 50, y: 2, z: 50 });
    expect(outside.primary).toBeNull();
    expect(outside.fallbackWeight).toBe(1);
    mgr.dispose();

    const webglGrid = createProbeGrid({ renderer: { backend: { isWebGPUBackend: false } } });
    expect(webglGrid.userData.webglFallback).toBe(true);
  });
});

describe('physical sky, volumetric light beams, froxels, post & look-dev diagnostics', () => {
  it('supports physical Hillaire scattering sky mode and live switching', () => {
    const scene = new THREE.Scene();
    const sky = createSky(scene, makeStubRenderer(), undefined, QUALITY_PRESETS.low, { model: 'physical' });
    expect(sky.model).toBe('physical');
    expect(sky.uniforms.physicalMix.value).toBe(1);
    expect(sky.uniforms.rayleigh.value.z).toBeCloseTo(PHYSICAL_SKY_DEFAULTS.rayleigh[2], 6);
    sky.setModel('stylized');
    expect(sky.model).toBe('stylized');
    expect(sky.uniforms.physicalMix.value).toBe(0);
    sky.dispose();
  });

  it('builds volumetric light beams and froxel fog with WebGL 2 fallback', () => {
    const scene = new THREE.Scene();
    const beam = createVolumetricLightBeam(scene, { length: 12, position: [0, 8, 0], target: [0, 0, 0] });
    expect(beam.mesh.parent).toBe(scene);
    const spot = new THREE.SpotLight('#ffaa66', 50, 20, Math.PI / 6);
    spot.position.set(2, 10, 2);
    spot.target.position.set(2, 0, 2);
    scene.add(spot, spot.target);
    spot.updateMatrixWorld(true);
    spot.target.updateMatrixWorld(true);
    beam.attachTo(spot);
    expect(beam.mesh.position.x).toBeCloseTo(2, 4);
    beam.dispose();

    // WebGL 2 renderer -> graceful fallback
    const webglFroxel = createFroxelVolumetricFog({ backend: { isWebGPUBackend: false } });
    expect(webglFroxel.supported).toBe(false);
    const dummyNode = vec3(1, 0, 0);
    expect(webglFroxel.applyTo(dummyNode, null)).toBe(dummyNode);

    // WebGPU compute renderer -> full 3-pass compute froxels
    const webgpuRenderer = {
      backend: { isWebGPUBackend: true, device: { createComputePipeline() {} } },
      compute: vi.fn(),
    };
    const gpuFroxel = createFroxelVolumetricFog(webgpuRenderer, { width: 32, height: 18, depth: 16 });
    expect(gpuFroxel.supported).toBe(true);
    expect(gpuFroxel.computeNodes.length).toBe(5);
    gpuFroxel.update(webgpuRenderer, new THREE.PerspectiveCamera());
    expect(webgpuRenderer.compute).toHaveBeenCalledTimes(1);
    gpuFroxel.dispose();
  });

  it('fixes albedo/metalrough debug views, supports pbr-validator, false-color nodes & calibration rig', () => {
    expect(DEBUG_VIEWS).toContain('pbr-validator');
    expect(POST_OVERLAYS).toEqual(['none', 'false-color', 'clipping']);
    expect(arriFalseColorNode(vec3(0.18, 0.18, 0.18)).isNode).toBe(true);
    expect(channelClippingNode(vec3(1.0, 0.2, 0.1)).isNode).toBe(true);

    const scene = new THREE.Scene();
    const origMat = new THREE.MeshStandardNodeMaterial({ color: '#c04020', roughness: 0.3, metalness: 0.9 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), origMat);
    scene.add(mesh);

    const dbg = createDebugViewController(scene);
    dbg.setMode('albedo');
    expect(scene.overrideMaterial).toBeNull();
    expect(mesh.material).not.toBe(origMat);
    expect(mesh.material.name).toBe('debug-albedo');

    dbg.setMode('pbr-validator');
    expect(mesh.material.name).toBe('debug-pbr-validator');

    dbg.setMode('lit');
    expect(mesh.material).toBe(origMat);
    dbg.dispose();

    const cal = createCalibrationRig();
    expect(cal.meshes.length).toBe(4);
    const cam = new THREE.PerspectiveCamera();
    cal.attachTo(cam);
    expect(cal.group.parent).toBe(cam);
    cal.dispose();
  });

  it('wires neutral tone mapping, TAAU, VXGI, stochastic SSR+denoise, overlays, and fixes autoExposure enabled option', () => {
    const ae = createAutoExposure({ enabled: true });
    expect(ae.enabled).toBe(true);
    expect(POST.exposure.neutral).toBe(1.0);

    const renderer = makeStubRenderer({ webgpu: true });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
    const { quality } = withSettings(QUALITY_PRESETS.high, new URLSearchParams('g.aa=temporal-upscale-taau&g.vxgi=64-voxels&g.ssr=stochastic-ggx-denoise'));
    const post = createPost(renderer, scene, camera, quality, { tone: 'neutral', upscale: { scale: 0.67, sharpness: 0.25, fsr: true } });

    expect(renderer.toneMapping).toBe(THREE.NeutralToneMapping);
    expect(post.vxgi).not.toBeNull();
    expect(post.ssr).not.toBeNull();
    expect(post.setOverlay('false-color')).toBe('false-color');
    expect(post.overlay).toBe('false-color');
    expect(post.setOverlay('clipping')).toBe('clipping');
    expect(post.setOverlay('none')).toBe('none');
    post.dispose();
  });

  it('validates all 12 art-style look themes and round-trips shadowsTint/highlightsTint', () => {
    expect(LOOK_THEME_IDS.length).toBeGreaterThanOrEqual(12);
    for (const id of LOOK_THEME_IDS) {
      const res = validateLookPreset(LOOK_THEMES[id]);
      expect(res.valid, `Theme ${id} errors: ${res.errors.join(', ')}`).toBe(true);
    }
    const ctx = createLightingContext();
    applyLookPreset('anime-cel-bright', { context: ctx });
    const exported = serializeLook({ name: 'Roundtrip', context: ctx });
    expect(validateLookPreset(exported).valid).toBe(true);
    expect(exported.liveGrade.shadowsTint).toBe('#c8dcff');
    expect(exported.liveGrade.highlightsTint).toBe('#fff8e8');
  });

  it('builds stylized materials and PBR specular occlusion / horizon fade / shadow terminator nodes', () => {
    const ctx = createLightingContext();
    const mat = createStylizedMaterial({ bands: 4, rimStrength: 0.6, context: ctx });
    expect(mat.isMeshStandardNodeMaterial).toBe(true);
    expect(mat.userData.stylizedUniforms.bands.value).toBe(4);
    expect(mat.userData.directedLighting.stylized).toBe(true);
    expect(STYLIZED_DEFAULTS.bands).toBe(3);

    expect(specularOcclusion(float(0.5), float(0.8), float(0.4)).isNode).toBe(true);
    expect(horizonFade(vec3(0, 1, 0), vec3(0, 1, 0)).isNode).toBe(true);
    expect(softenShadowTerminator(vec3(0, 1, 0), vec3(0, 1, 0), vec3(0, 1, 0), float(0.5)).isNode).toBe(true);
    mat.dispose();
  });

  it('wires volumes, overlay, prewarm, and accurate backend reporting into createDirectedLighting', async () => {
    const ctx = createLightingContext();
    const { rig, renderer, camera } = makeTestRig({
      preset: 'low',
      context: ctx,
      enableAutoExposure: true,
      volumes: [{ id: 'cave', sphere: [0, 2, 0, 5], exposure: 1.4, fogDensityScale: 1.8, bloomGain: 1.3 }],
    });
    renderer.getPixelRatio = () => 1;
    camera.position.set(0, 2, 0);
    expect(rig.autoExposure.enabled).toBe(true);
    expect(rig.audit().backend).toBe('webgl2');
    expect(rig.audit().activeVolumes).toBe(1);
    expect(rig.setOverlay('false-color')).toBe('false-color');
    expect(rig.audit().overlay).toBe('false-color');

    rig.update(1 / 60);
    expect(rig.sky.uniforms.fogScale.value).toBeCloseTo(1.8, 3);
    expect(ctx.hourly.bloomGain.value).toBeCloseTo(1.3, 3);

    const pre = await rig.prewarm();
    expect(pre.renderCompiled).toBe(false);
    rig.dispose();
  });
});
