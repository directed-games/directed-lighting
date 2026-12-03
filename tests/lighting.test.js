import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three/webgpu';
import { vec2, vec3, float } from 'three/tsl';
import {
  createLightingContext,
  QUALITY_PRESETS,
  SETTINGS,
  withSettings,
  optionId,
  currentOption,
  upscaleSettings,
  setWind,
  setInstanceWind,
  sunAt,
  tiltFor,
  keysAt,
  createSky,
  createDaylight,
  createWeather,
  WEATHER,
  makeGradeLUT,
  makeIdentityLUT,
  POST,
  createPost,
  createLampPools,
  createLampPoolController,
  extractEmissiveSources,
  mergeStillShadows,
  mergeInstanceShadows,
  mergeStillDepth,
  createContactShadows,
  createProbeGrid,
  createProbeManager,
  createReflectionProbe,
  createWarmup,
  createLightingVolumes,
  initAreaLights,
  createAreaLight,
  makeSpotCookieTexture,
  createSpotLightPool,
  createSpotLightController,
  createColorGradeUniforms,
  applyLiveColorGrade,
  parseCubeLUT,
  createAutoExposure,
  createScreenSpaceGodrays,
  createVolumetricFogVolume,
  makeNoiseTexture3D,
  createSpills,
  makeVariationTexture,
  createEmissiveMaterial,
  createLayeredSurfaceMaterial,
  createFoliageMaterial,
  swayFoliage,
  SkyReflection,
  applyBakedLight,
  groundReflect,
  createWaterMaterial,
  createGlassMaterial,
  createSubsurfaceMaterial,
  LOOK_THEMES,
  LOOK_THEME_IDS,
  validateLookPreset,
  serializeLook,
  applyLookPreset,
  encodeLookToParam,
  decodeLookFromParam,
  makeProceduralIESTexture,
  createIESSpotLight,
  makeProjectionTexture,
  createProjectorLight,
  enableClusteredLighting,
  createAutoScaler,
  collectTraceableMeshes,
  createRayTracedLighting,
  ensureLightmapUVs,
  createGPULightMapper,
  inspectMaterials,
  createDebugViewController,
  prepareGLTF,
  createStormSystem,
  createTourController,
  createFlashlight,
  generateStar,
  generateStarCatalog,
  createStarfield,
} from '../src/index.js';

import { SCENES, SCENE_MAP, resolveScene } from '../demo/scenes/index.js';
import { configureDemoTextures, makeProceduralPBR } from '../demo/textures.js';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal stand-in for `createSky()` covering what daylight and weather read and write. */
function makeFakeSky() {
  return {
    sun: new THREE.DirectionalLight('#ffffff', 1),
    sunDir: new THREE.Vector3(0, 1, 0),
    uniforms: {
      top: { value: new THREE.Color() },
      horizon: { value: new THREE.Color() },
      ground: { value: new THREE.Color() },
      haze: { value: new THREE.Color() },
      sunColour: { value: new THREE.Color() },
      glow: { value: 0 },
      density: { value: 0 },
      cloudLight: { value: 0 },
      stars: { value: 0 },
      spin: { value: 0 },
      sunShown: { value: 1 },
      air: { value: 1 },
      cover: { value: 0 },
      cloudy: { value: 0 },
      murk: { value: 0 },
      blue: { value: 0 },
    },
    setLight(dir, col, intensity) {
      this.sunDir.copy(dir).normalize();
      this.sun.color.copy(col);
      this.sun.intensity = intensity;
    },
    environment() {},
  };
}

describe('standalone package self-containment', () => {
  it('has zero relative imports escaping the package root', () => {
    const walk = (dir, out = []) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules' && e.name !== 'dist-demo') walk(p, out);
        } else if (/\.(m?js|html)$/.test(e.name)) {
          out.push(p);
        }
      }
      return out;
    };
    const specRe = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
    const escapes = [];
    for (const file of walk(PKG_ROOT)) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(specRe)) {
        const spec = m[1] || m[2];
        if (!spec || !/^\.{1,2}\//.test(spec)) continue;
        const target = resolve(dirname(file), spec.split('?')[0]);
        if (!target.startsWith(PKG_ROOT)) escapes.push(`${file} -> ${spec}`);
      }
    }
    expect(escapes).toEqual([]);
  });

  it('ships the agent guide in the package', () => {
    const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
    expect(pkg.files).toEqual(expect.arrayContaining(['INTEGRATION.md', 'llms.txt']));
    const guide = readFileSync(join(PKG_ROOT, 'INTEGRATION.md'), 'utf8');
    for (const term of ["sun: 'drive'", "post: 'node'", 'overhaul', 'rig.check()', 'setEnabled', 'github:directed-games/directed-lighting#']) expect(guide).toContain(term);
  });
});

describe('context isolation', () => {
  it('creates independent uniform contexts including liveGrade', () => {
    const a = createLightingContext();
    const b = createLightingContext();
    a.bakedLight.lamps.value = 0.25;
    a.surface.wet.value = 1;
    a.liveGrade.temperature.value = 0.5;
    expect(b.bakedLight.lamps.value).toBe(1);
    expect(b.surface.wet.value).toBe(0);
    expect(b.liveGrade.temperature.value).toBe(0);
    setWind({ toward: [0, 1], strength: 0.5, context: a });
    expect(a.wind.toward.value.x).toBeCloseTo(0);
    expect(a.wind.toward.value.y).toBeCloseTo(1);
    expect(b.wind.strength.value).toBe(1);
  });
});

describe('quality presets & settings', () => {
  it('defines low, medium, high, ultra presets and applies URL overrides including GI/SSR/DoF/FX', () => {
    for (const name of ['low', 'medium', 'high', 'ultra']) {
      const q = QUALITY_PRESETS[name];
      expect(q).toBeTruthy();
      expect(q.pixelRatio).toBeGreaterThan(0);
      expect(q.renderScale).toBeGreaterThan(0);
    }
    const { quality, changed } = withSettings(
      QUALITY_PRESETS.low,
      new URLSearchParams('g.shadowMap=4096&g.cascades=two-cascades&g.bloom=off&g.ssgi=half-resolution&g.ssr=full-resolution&g.dof=on&g.lensflare=on&g.chromaticAberration=subtle'),
    );
    expect(changed).toEqual(['shadowMap', 'cascades', 'ssgi', 'ssr', 'bloom', 'lensflare', 'dof', 'chromaticAberration']);
    expect(quality.shadowMap).toBe(4096);
    expect(quality.cascades).toBe(2);
    expect(quality.bloom).toBe(false);
    expect(quality.ssgi).toBeTruthy();
    expect(quality.ssr).toBeTruthy();
    expect(quality.dof).toBeTruthy();
    expect(quality.lensflare).toBeTruthy();
    expect(quality.chromaticAberration).toBeTruthy();
    const bloomSetting = SETTINGS.find((s) => s.key === 'bloom');
    expect(currentOption(bloomSetting, quality)).toBe('Off');
    expect(optionId('Half resolution, 8 samples')).toBe('half-resolution-8-samples');
  });

  it('runs ambient occlusion at half resolution on high and full resolution on ultra', () => {
    expect(QUALITY_PRESETS.high.ao.scale).toBe(0.5);
    expect(QUALITY_PRESETS.ultra.ao.scale).toBe(1);
    expect(QUALITY_PRESETS.ultra.ao.samples).toBe(QUALITY_PRESETS.high.ao.samples);
  });

  it('names the ambient occlusion option every preset uses', () => {
    const aoSetting = SETTINGS.find((s) => s.key === 'ao');
    const used = ['low', 'medium', 'high', 'ultra'].map((name) => currentOption(aoSetting, QUALITY_PRESETS[name]));
    expect(used).not.toContain(null);
    expect(new Set(used).size).toBe(4);
  });

  it('computes FSR 1 render scale and log2 mip bias', () => {
    expect(upscaleSettings(QUALITY_PRESETS.high).mipBias).toBeCloseTo(Math.log2(0.67));
    expect(upscaleSettings(QUALITY_PRESETS.ultra).fsr).toBe(false);
    expect(upscaleSettings(QUALITY_PRESETS.ultra, new URLSearchParams('rcas=1')).fsr).toBe(true);
    expect(upscaleSettings(QUALITY_PRESETS.high, new URLSearchParams('fsr=0'))).toMatchObject({ scale: 1, fsr: false, mipBias: 0 });
  });
});

describe('daylight, weather, lighting volumes & auto-exposure', () => {
  it('interpolates sun trajectory, day/night keys, and live LUT grade overrides', () => {
    const tilt = tiltFor([-0.45, 0.72, 0.53]);
    const noon = sunAt(12, tilt);
    expect(noon.y).toBeGreaterThan(0.5);
    const [a, b, t] = keysAt(12);
    expect(a.hour).toBe(8);
    expect(b.hour).toBe(12);
    expect(t).toBe(1);

    const ctx = createLightingContext();
    const fakeSky = makeFakeSky();
    const fakeRenderer = { toneMappingExposure: 1.0 };

    const daylight = createDaylight({ sky: fakeSky, renderer: fakeRenderer, hour: 0, minutes: 0, context: ctx });
    expect(fakeSky.uniforms.stars.value).toBeCloseTo(1);
    expect(ctx.hourly.grades.value.z).toBeCloseTo(1);
    daylight.setHour(14.3, { refreshEnv: false });
    expect(fakeSky.uniforms.stars.value).toBeCloseTo(0);
    expect(ctx.hourly.grades.value.x).toBeCloseTo(1);
    daylight.setGradeOverride('dusk');
    expect(ctx.hourly.grades.value.y).toBeCloseTo(1);
    daylight.setGradeOverride(null);
    expect(ctx.hourly.grades.value.x).toBeCloseTo(1);

    const weather = createWeather({ sky: fakeSky, hold: 'haze' });
    expect(weather.name).toBe('haze');
    expect(fakeSky.uniforms.blue.value).toBe(WEATHER.kinds.haze.blue);
    weather.set('blue', { refreshEnv: false });
    expect(weather.name).toBe('blue');
    expect(fakeSky.uniforms.blue.value).toBe(1);
  });

  it('applies an eye-adaptation gain every frame without compounding it', () => {
    const renderer = { toneMappingExposure: 1.0 };
    const daylight = createDaylight({ sky: makeFakeSky(), renderer, hour: 12, minutes: 0, context: createLightingContext() });
    const base = renderer.toneMappingExposure;
    for (let frame = 0; frame < 120; frame++) daylight.setAdaptation(1.2);
    expect(renderer.toneMappingExposure).toBeCloseTo(base * 1.2);
    expect(daylight.adaptation).toBe(1.2);
    daylight.setExposure(1.5);
    expect(renderer.toneMappingExposure).toBeCloseTo(base * 1.2 * 1.5);
    daylight.setAdaptation(1);
    expect(renderer.toneMappingExposure).toBeCloseTo(base * 1.5);
  });

  it('carries the sky across sunset and sunrise with a twilight instead of switching it with the light', () => {
    const sky = makeFakeSky();
    let tw = null;
    sky.setTwilight = (dir, amount, night) => { tw = { y: dir.y, amount, night }; };
    const make = (config) => createDaylight({ sky, renderer: { toneMappingExposure: 1 }, hour: 12, minutes: 0, context: createLightingContext(), config });
    const daylight = make(null);
    const sunIsLight = () => Math.abs(sky.sunDir.y - tw.y) < 1e-9; // setTwilight is always handed the sun's direction
    // How much of the sky is lit from where the sun is: the light's own sky while the light is the sun, plus the twilight.
    const sunSky = () => (sunIsLight() ? 0.85 * sky.uniforms.sunShown.value + 0.15 * tw.night : 0) + tw.amount;

    expect(tw).toEqual({ y: tw.y, amount: 0, night: 1 }); // noon: no twilight, the day sky whole
    expect(sky.uniforms.sunShown.value).toBe(1);

    for (const [before, after] of [[17.999, 18.001], [6.001, 5.999]]) {
      daylight.setHour(before, { refreshEnv: false }); // the sun is the light, on the horizon
      expect(sunIsLight()).toBe(true);
      expect(sky.uniforms.sunShown.value).toBeLessThan(0.01); // god rays, disc and fog glow have gone out
      expect(sunSky()).toBeCloseTo(1, 2);
      daylight.setHour(after, { refreshEnv: false }); // the moon is the light; the sky is still the sun's
      expect(sunIsLight()).toBe(false);
      expect(sky.uniforms.sunShown.value).toBe(0);
      expect(tw.night).toBeLessThan(0.01); // the night sky has not come up yet
      expect(sunSky()).toBeCloseTo(1, 2);
    }

    daylight.setHour(0, { refreshEnv: false }); // deep night: the night sky alone
    expect(tw.amount).toBe(0);
    expect(tw.night).toBe(1);

    const plain = make({ twilight: false }); // the old behaviour: the sky changes with the light
    plain.setHour(18.001, { refreshEnv: false });
    expect(tw.amount).toBe(0);
    expect(tw.night).toBe(1);
  });

  it('blends interior/exterior lighting volumes and updates auto-exposure', () => {
    const vols = createLightingVolumes({
      zones: [
        { id: 'interior', box: [-2, 0, -2, 2, 4, 2], fade: 2, exposure: 1.4, fogDensityScale: 0.2, grade: 'night' },
        { id: 'alcove', sphere: [0, 1, 0, 1], fade: 1, priority: 2, exposure: 1.8 },
      ],
    });
    const far = vols.sample({ x: 20, y: 1, z: 20 });
    expect(far.exposure).toBe(1);
    expect(far.active.length).toBe(0);

    const mid = vols.sample({ x: 0, y: 1, z: 0 });
    expect(mid.exposure).toBeCloseTo(1.8);
    expect(mid.fogDensityScale).toBeCloseTo(0.2);
    expect(mid.grade).toBe('night');

    const ae = createAutoExposure({ minGain: 0.5, maxGain: 2.0, targetLuma: 0.5 });
    expect(ae.update(1, { estimatedLuminance: 0.25 })).toBe(1.0); // disabled
    ae.setEnabled(true);
    const boosted = ae.update(1.0, { estimatedLuminance: 0.25 });
    expect(boosted).toBeGreaterThan(1.2);
  });
});

describe('live color grading & .cube LUT parser', () => {
  it('creates live grading uniforms, applies TSL grade node, and parses .cube LUTs', () => {
    const u = createColorGradeUniforms({ temperature: 0.4, contrast: 1.2 });
    const graded = applyLiveColorGrade(vec3(0.5, 0.5, 0.5), u);
    expect(graded).toBeTruthy();
    u.reset();
    expect(u.temperature.value).toBe(0);
    expect(u.contrast.value).toBe(1);

    const cubeText = [
      'TITLE "Test 2x2x2"',
      'LUT_3D_SIZE 2',
      '0 0 0',
      '1 0 0',
      '0 1 0',
      '1 1 0',
      '0 0 1',
      '1 0 1',
      '0 1 1',
      '1 1 1',
    ].join('\n');
    const parsed = parseCubeLUT(cubeText);
    expect(parsed.size).toBe(2);
    expect(parsed.texture3D.isData3DTexture).toBe(true);
    expect(makeIdentityLUT(4).isData3DTexture).toBe(true);
  });
});

describe('post LUT, lamp/area/spot lights, probes, warmup & shadow helpers', () => {
  it('builds a 3D grading LUT texture', () => {
    const lut = makeGradeLUT(POST.grades.day, 8);
    expect(lut.isData3DTexture).toBe(true);
    expect(lut.image.width).toBe(8);
    expect(lut.image.data.length).toBe(8 * 8 * 8 * 4);
  });

  it('allocates point pools, LTC area lights, and shadow-casting spot pools', () => {
    const scene = new THREE.Scene();
    const pools = createLampPools(scene, { dynamic: 1 });
    expect(pools.dynamic.length).toBe(1);

    const nearSource = { at: new THREE.Vector3(1, 1, 0), colour: new THREE.Color('#ff0088'), strength: 10, reach: 10 };
    const farSource = { at: new THREE.Vector3(50, 1, 0), colour: new THREE.Color('#00ffff'), strength: 10, reach: 10 };
    const controller = createLampPoolController({ pools, sources: { dynamic: [nearSource, farSource] } });
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1, 0);

    controller.update(camera, 0.3, 1);
    expect(pools.dynamic[0].position.x).toBeCloseTo(1);
    controller.update(camera, 1.0, 1);
    expect(pools.dynamic[0].intensity).toBeCloseTo(10);

    expect(initAreaLights()).toBe(true);
    const area = createAreaLight(scene, { intensity: 12, width: 2, height: 1, panel: true });
    expect(area.light.isRectAreaLight).toBe(true);
    expect(area.panel).toBeTruthy();
    area.setIntensity(6);
    expect(area.light.intensity).toBe(6);
    area.dispose();

    const cookie = makeSpotCookieTexture({ kind: 'window', size: 32 });
    expect(cookie.image.width).toBe(32);
    const spots = createSpotLightPool(scene, { count: 2, shadowCount: 1, shadowMapSize: 512 });
    expect(spots[0].castShadow).toBe(true);
    expect(spots[1].castShadow).toBe(false);
    const spotCtrl = createSpotLightController({
      pool: spots,
      sources: [{ at: new THREE.Vector3(0, 4, 0), target: new THREE.Vector3(0, 0, 0), colour: new THREE.Color('#fff'), strength: 20, reach: 15, map: cookie }],
    });
    spotCtrl.update(camera, 1, 1);
    expect(spots[0].intensity).toBeCloseTo(20);
    expect(spots[0].map).toBe(cookie);

    const glowMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ name: 'neon' }));
    glowMesh.position.set(2, 2, 2);
    const extracted = extractEmissiveSources([glowMesh], (m) => (m.name === 'neon' ? { colour: '#00ffaa', glow: 4 } : null));
    expect(extracted.length).toBeGreaterThan(0);
  });

  it('runs progressive probe manager, local reflection probe, and warmup helper', () => {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    scene.add(box);

    const warmup = createWarmup(scene, { frames: 2 });
    expect(box.frustumCulled).toBe(false);
    expect(warmup.done).toBe(false);
    warmup.step();
    expect(warmup.done).toBe(false);
    warmup.step();
    expect(warmup.done).toBe(true);
    expect(box.frustumCulled).toBe(true);

    const ctx = createLightingContext();
    ctx.bakedLight.light.value.setRGB(0.2, 0.2, 0.2);
    const grid = createProbeGrid({ size: [10, 4, 10], resolution: [2, 2, 2], context: ctx });
    let bakedCalls = 0;
    grid.bake = (_r, _s, opts) => {
      bakedCalls += opts.count;
      // During bake, bakedLight is neutral white
      expect(ctx.bakedLight.light.value.r).toBeCloseTo(1);
    };
    const mgr = createProbeManager({ grids: [grid], renderer: {}, scene, context: ctx });
    expect(mgr.done).toBe(false);
    mgr.step(4);
    expect(mgr.progress).toBeCloseTo(0.5);
    expect(ctx.bakedLight.light.value.r).toBeCloseTo(0.2);
    mgr.step(8);
    expect(mgr.done).toBe(true);
    expect(bakedCalls).toBe(8);

    const probe = createReflectionProbe({ size: 32 });
    expect(probe.sampleReflection(float(0.2))).toBeTruthy();
    probe.dispose();
  });

  it('merges static shadow proxies, depth proxies, and updates contact shadows', () => {
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    box.castShadow = true;
    scene.add(box);

    const depthScene = new THREE.Scene();
    const depthResult = mergeStillDepth(depthScene, [box]);
    expect(depthResult.merged).toBe(1);
    expect(depthResult.proxies.length).toBe(1);

    const shadowResult = mergeStillShadows(scene, [box], sun);
    expect(shadowResult.merged).toBe(1);
    expect(box.castShadow).toBe(false);
    expect(shadowResult.proxies.length).toBe(1);

    const contact = createContactShadows(scene);
    const g = contact.group('actors');
    g.begin();
    g.add(0, 0, 0, 0.5, 0);
    contact.commit();
    expect(contact.mesh.count).toBe(1);
    expect(contact.mesh.visible).toBe(true);
  });
});

describe('post pipeline occlusion passes', () => {
  const buildPost = (overrides) => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    const sun = new THREE.DirectionalLight();
    return createPost({ contextNode: null }, scene, camera, { ...QUALITY_PRESETS.high, ...overrides }, {
      occlusion: new THREE.Scene(), sun, context: createLightingContext(),
    });
  };
  const SSGI = { scale: 0.5, slices: 1, steps: 8, intensity: 4 };

  it('runs GTAO when screen-space GI is off', () => {
    const post = buildPost({ ssgi: false });
    expect(post.ao).toBeTruthy();
    expect(post.prePass).toBeTruthy();
  });

  it('skips GTAO when screen-space GI already supplies ambient occlusion', () => {
    const post = buildPost({ ssgi: SSGI });
    expect(post.ssgi).toBeTruthy();
    expect(post.ao).toBeNull();
  });

  it('keeps the depth prepass for contact shadows when GTAO is skipped', () => {
    expect(buildPost({ ssgi: SSGI }).prePass).toBeTruthy();
    expect(buildPost({ ssgi: SSGI, contact: false }).prePass).toBeNull();
  });
});

describe('foliage LOD fade uniforms', () => {
  const postFor = (aa, ctx, camera) => {
    const post = createPost({ contextNode: null }, new THREE.Scene(), camera, { ...QUALITY_PRESETS.high, aa }, { context: ctx });
    post.pipeline.render = () => {}; // no GPU in unit tests
    return post;
  };

  it('publishes the camera world position as the shared fade eye every frame', () => {
    const ctx = createLightingContext(), camera = new THREE.PerspectiveCamera();
    const post = postFor('traa', ctx, camera);
    camera.position.set(3, 4, 5);
    post.render();
    expect(ctx.fade.eye.value.toArray()).toEqual([3, 4, 5]);
  });

  it('animates the dither pattern only when temporal AA can resolve it', () => {
    const temporal = createLightingContext(), fixed = createLightingContext();
    const withTRAA = postFor('traa', temporal, new THREE.PerspectiveCamera());
    const withFXAA = postFor('fxaa', fixed, new THREE.PerspectiveCamera());
    for (let i = 0; i < 3; i++) { withTRAA.render(); withFXAA.render(); }
    expect(temporal.fade.frame.value).toBe(3);
    expect(fixed.fade.frame.value).toBe(0);
  });
});

describe('demo procedural textures', () => {
  it('apply the anisotropy chosen in the quality settings', () => {
    configureDemoTextures({ anisotropy: 8 });
    const pbr = makeProceduralPBR({ size: 16 });
    expect([pbr.albedo.anisotropy, pbr.normal.anisotropy, pbr.ormh.anisotropy]).toEqual([8, 8, 8]);
    configureDemoTextures({ anisotropy: 1 });
    expect(makeProceduralPBR({ size: 16 }).albedo.anisotropy).toBe(1);
  });
});

describe('sky dome', () => {
  it('sorts after ordinary opaque meshes so sky pixels hidden behind geometry fail the depth test', () => {
    const scene = new THREE.Scene();
    const sky = createSky(scene, {}, undefined, QUALITY_PRESETS.low);
    expect(sky.dome.renderOrder).toBeGreaterThan(new THREE.Mesh().renderOrder);
    expect(sky.dome.material.transparent).toBe(false);
    expect(sky.dome.material.depthTest).toBe(true);
    expect(sky.dome.material.depthWrite).toBe(false);
  });
});

describe('tiling 3D noise texture', () => {
  it('holds one byte per voxel with repeat wrapping on all three axes', () => {
    const noise = makeNoiseTexture3D(16);
    expect(noise.isData3DTexture).toBe(true);
    expect(noise.image.data.length).toBe(16 * 16 * 16);
    expect([noise.wrapS, noise.wrapT, noise.wrapR]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping, THREE.RepeatWrapping]);
  });

  it('covers a usable contrast range', () => {
    const data = makeNoiseTexture3D(16).image.data;
    let low = 255, high = 0;
    for (const v of data) { low = Math.min(low, v); high = Math.max(high, v); }
    expect(low).toBeLessThan(80);
    expect(high).toBeGreaterThan(175);
  });

  it('tiles without a seam: the step across the wrap is no larger than steps inside', () => {
    const n = 16, data = makeNoiseTexture3D(n).image.data;
    const at = (x, y, z) => data[(z * n + y) * n + x];
    let inside = 0, across = 0;
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) {
      for (let x = 0; x < n - 1; x++) inside = Math.max(inside, Math.abs(at(x + 1, y, z) - at(x, y, z)));
      across = Math.max(across, Math.abs(at(0, y, z) - at(n - 1, y, z)), Math.abs(at(y, 0, z) - at(y, n - 1, z)), Math.abs(at(y, z, 0) - at(y, z, n - 1)));
    }
    expect(across).toBeLessThanOrEqual(inside);
  });

  it('is deterministic', () => {
    expect(Array.from(makeNoiseTexture3D(8).image.data)).toEqual(Array.from(makeNoiseTexture3D(8).image.data));
  });
});

describe('merged shadow proxies stay visible to every shadow-casting light', () => {
  const casterScene = () => {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    box.castShadow = true;
    scene.add(box);
    return { scene, box };
  };

  it('shows merged static casters to shadow-casting lights already in the scene', () => {
    const { scene, box } = casterScene();
    const sun = new THREE.DirectionalLight();
    const spot = new THREE.SpotLight();
    spot.castShadow = true;
    const fill = new THREE.SpotLight();
    scene.add(spot, fill);

    const { proxies } = mergeStillShadows(scene, [box], sun);
    expect(box.castShadow).toBe(false);
    expect(sun.shadow.camera.layers.test(proxies[0].layers)).toBe(true);
    expect(spot.shadow.camera.layers.test(proxies[0].layers)).toBe(true);
    expect(fill.shadow.camera.layers.test(proxies[0].layers)).toBe(false);
  });

  it('shows merged instanced casters to shadow-casting lights already in the scene', () => {
    const { scene, box } = casterScene();
    const spot = new THREE.SpotLight();
    spot.castShadow = true;
    scene.add(spot);

    const { proxies } = mergeInstanceShadows(scene, [{ geometry: box.geometry, material: box.material, matrices: [new THREE.Matrix4()], owners: [box] }], new THREE.DirectionalLight());
    expect(proxies.length).toBe(1);
    expect(spot.shadow.camera.layers.test(proxies[0].layers)).toBe(true);
  });

  it('shows merged casters to pooled shadow spotlights created after the merge', () => {
    const { scene, box } = casterScene();
    const { proxies } = mergeStillShadows(scene, [box], new THREE.DirectionalLight());
    const [shadowed, plain] = createSpotLightPool(scene, { count: 2, shadowCount: 1, shadowMapSize: 256 });
    expect(shadowed.shadow.camera.layers.test(proxies[0].layers)).toBe(true);
    expect(plain.shadow.camera.layers.test(proxies[0].layers)).toBe(false);
  });
});

describe('TSL shader & volumetric builders', () => {
  it('constructs layered surface, emissive, foliage, spills, water, glass, subsurface, and volumetrics', () => {
    const ctx = createLightingContext();
    const variation = makeVariationTexture(32);
    expect(variation.image.width).toBe(32);

    const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const layered = createLayeredSurfaceMaterial({
      layerA: { albedo: dummyTex, normal: dummyTex, ormh: dummyTex },
      layerB: { albedo: dummyTex, normal: dummyTex, ormh: dummyTex },
      variation,
      quality: { parallax: 4, tilingBreak: true },
      context: ctx,
    });
    expect(layered.isMeshStandardNodeMaterial).toBe(true);
    expect(layered.colorNode).toBeTruthy();
    expect(layered.normalNode).toBeTruthy();
    expect(layered.userData.trace).toBeTruthy();

    applyBakedLight(layered, { lightmap: { texture: dummyTex, intensity: 1 }, aovis: dummyTex, env: dummyTex, context: ctx });
    expect(typeof layered.setupLightMap).toBe('function');
    expect(typeof layered.setupEnvironment).toBe('function');
    expect(layered.setupEnvironment()).toBeInstanceOf(SkyReflection);

    const neon = createEmissiveMaterial({ colour: '#ff33aa', nightOnly: true, context: ctx });
    expect(neon.emissiveNode).toBeTruthy();
    expect(neon.userData.trace).toBeTruthy();

    const foliage = createFoliageMaterial({ albedo: dummyTex, normal: dummyTex, useLodFade: true, context: ctx });
    swayFoliage(foliage, { context: ctx });
    expect(foliage.positionNode).toBeTruthy();
    expect(foliage.maskNode).toBeTruthy();
    expect(foliage.userData.trace).toBeTruthy();

    const geom = new THREE.PlaneGeometry(1, 1);
    setInstanceWind(geom, [{ at: [1, 0, 2], rot: 0.5 }]);
    expect(geom.attributes.windOrigin.count).toBe(1);

    const spills = createSpills([{ id: 'puddle-1', at: [0, 0, 0], scale: 2 }]);
    expect(spills.spots().length).toBe(1);
    const field = spills.field(vec2(0, 0));
    expect(field.pool).toBeTruthy();
    const refl = groundReflect({ pool: field.pool, context: ctx });
    expect(refl).toBeTruthy();
    expect(spills.check(() => false)).toEqual(['puddle-1']);
    expect(spills.spots().length).toBe(0);

    const water = createWaterMaterial({ planarReflect: true, context: ctx });
    expect(water.isMeshPhysicalNodeMaterial).toBe(true);
    expect(water.userData.reflect).toBeTruthy();

    const glass = createGlassMaterial();
    expect(glass.isMeshPhysicalNodeMaterial).toBe(true);
    expect(glass.transmission).toBeGreaterThan(0.5);

    const sss = createSubsurfaceMaterial({ context: ctx });
    expect(sss.emissiveNode).toBeTruthy();
    expect(sss.userData.trace).toBeTruthy();

    const volFog = createVolumetricFogVolume();
    expect(volFog.mesh.isMesh).toBe(true);
    volFog.dispose();

    const depthNode = { sample: () => ({ r: float(1) }) };
    const gr = createScreenSpaceGodrays({ depthNode });
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    cam.lookAt(0, 1, -1);
    cam.updateMatrixWorld();
    gr.update(cam, new THREE.Vector3(0, 0.5, -1).normalize(), new THREE.Color('#ffcc88'), 1);
    expect(gr.visibility.value).toBeGreaterThan(0);
  });
});

describe('multi-scene demo showcase registry', () => {
  it('builds and ticks all 5 showcase scenes cleanly (with field-glb, volumetric fog & <=16 WebGPU samplers)', () => {
    expect(SCENES.length).toBe(5);
    expect(SCENES.map((s) => s.id)).not.toContain('oasis');
    expect(SCENES.map((s) => s.id)).toContain('field-glb');
    expect(SCENES.map((s) => s.id)).not.toContain('cathedral');
    expect(resolveScene('unknown').id).toBe('the-room');
    expect(Object.keys(SCENE_MAP['the-room'].cameras)).toEqual(['threshold', 'shaft', 'desk', 'bounce', 'lamplight']);
    const dummyEnv = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    const contactGroup = { begin() {}, add() {} };

    for (const sc of SCENES) {
      expect(Object.keys(sc.cameras).length).toBeGreaterThanOrEqual(4);
      const scene = new THREE.Scene();
      const volumetricScene = new THREE.Scene();
      const ctx = createLightingContext();
      const fakeSky = {
        dome: new THREE.Mesh(new THREE.SphereGeometry(10, 8, 6), new THREE.MeshBasicMaterial()),
        sun: new THREE.DirectionalLight('#ffc796', 4),
        sunDir: new THREE.Vector3(0, 0.8, 0.6).normalize(),
      };
      const built = sc.build({ scene, volumetricScene, sky: fakeSky, env: dummyEnv, quality: QUALITY_PRESETS.high, ctx });
      expect(built.depthMeshes.length).toBeGreaterThan(0);
      expect(volumetricScene.children.length).toBeGreaterThan(0);
      expect(typeof built.update).toBe('function');
      if (sc.id === 'the-room') {
        expect(built.probeGrid && built.probeGrid.isLightProbeGrid).toBe(true);
        expect(built.probeGrid.parent).toBe(scene);
        expect(built.reflectionProbes.length).toBe(1);
        expect(typeof built.bakeHidden).toBe('function');
      }
      if (sc.id === 'field-glb') {
        expect(typeof built.loadGLBFile).toBe('function');
        expect(typeof built.clearGLB).toBe('function');
      }
      // Guardrail: every scene material must stay within WebGPU's 16-sampler stage budget
      const samplerReport = inspectMaterials(scene);
      expect(samplerReport.ok, `${sc.id} exceeded 16-sampler budget: ${JSON.stringify(samplerReport.materials[0])}`).toBe(true);
      built.update(1.0, 0.016, camera, contactGroup);
    }
  });
});

describe('Bucket 1: Look presets, themes & URL share encoding', () => {
  it('validates and safely applies every Look Theme (including studio-neutral) without corrupting Color uniforms', () => {
    expect(LOOK_THEME_IDS.length).toBeGreaterThanOrEqual(7);
    const ctx = createLightingContext();
    const fakeSky = makeFakeSky();
    fakeSky.uniforms.fogScale = { value: 1 };
    fakeSky.uniforms.fogNoise = { value: 0.4 };
    const renderer = { toneMappingExposure: 1 };
    const daylight = createDaylight({ sky: fakeSky, renderer, hour: 12, minutes: 0, context: ctx });
    const weather = createWeather({ sky: fakeSky, hold: 'clear' });
    const post = { gradeAmount: { value: 1 }, volumetricFog: { intensity: { value: 1 } } };

    for (const id of LOOK_THEME_IDS) {
      expect(validateLookPreset(LOOK_THEMES[id])).toEqual({ valid: true, errors: [] });
      applyLookPreset(id, { daylight, weather, sky: fakeSky, post, context: ctx });
      expect(ctx.liveGrade.shadowsTint.value.isColor).toBe(true);
      expect(ctx.liveGrade.highlightsTint.value.isColor).toBe(true);
    }
    expect(validateLookPreset({ version: 2 }).valid).toBe(false);
    expect(validateLookPreset({ version: 1, hour: 99 }).valid).toBe(false);

    applyLookPreset({ version: 1, windDirection: 135, weather: 'light' }, { daylight, weather, sky: fakeSky, post, context: ctx });
    const exported = serializeLook({ name: 'Roundtrip', daylight, weather, sky: fakeSky, post, context: ctx });
    expect(validateLookPreset(exported).valid).toBe(true);
    expect(exported.windDirection).toBeCloseTo(135, 0);
    const param = encodeLookToParam(exported);
    const decoded = decodeLookFromParam(param);
    expect(decoded.name).toBe('Roundtrip');
    expect(decoded.weather).toBe('light');
    expect(decodeLookFromParam('cyberpunk-wet').name).toBe('Cyberpunk Wet');
    expect(decodeLookFromParam('not-valid-base64!!!')).toBeNull();
  });
});

describe('Bucket 3: Photometric IES, ProjectorLight, ClusteredLighting & AutoScaler', () => {
  it('creates procedural IES profiles, IESSpotLight, ProjectorLight & ClusteredLighting', () => {
    const scene = new THREE.Scene();
    const iesTex = makeProceduralIESTexture('sconce');
    expect(iesTex.image.width).toBe(180);
    expect(iesTex.image.height).toBe(1);

    const ies = createIESSpotLight(scene, { intensity: 40, iesProfile: 'gallery' });
    expect(ies.light.isSpotLight).toBe(true);
    expect(ies.light.iesMap).toBeTruthy();
    ies.setProfile('streetlamp');
    expect(ies.light.iesMap).toBeTruthy();
    ies.dispose();

    const projTex = makeProjectionTexture({ kind: 'stained-glass', size: 64 });
    expect(projTex.image.width).toBe(64);
    const proj = createProjectorLight(scene, { intensity: 120, pattern: 'caustics' });
    expect(proj.light.isSpotLight).toBe(true);
    expect(proj.light.map).toBeTruthy();
    proj.dispose();

    const fakeRenderer = {};
    const clustered = enableClusteredLighting(fakeRenderer, { maxLights: 256 });
    expect(fakeRenderer.lighting).toBe(clustered);
    expect(clustered.maxLights).toBe(256);
  });

  it('scales dynamic resolution down on heavy frames and recovers on fast frames', () => {
    let appliedScale = 1;
    const scaler = createAutoScaler({
      initialScale: 1.0,
      targetFps: 60,
      minScale: 0.5,
      maxScale: 1.0,
      stepDown: 0.1,
      stepUp: 0.05,
      windowSize: 8,
      cooldownMs: 0,
      enabled: true,
      onScaleChange: (s) => { appliedScale = s; },
    });
    // Simulate 8 slow frames (30ms > 16.67ms * 1.12) -> steps down once
    for (let i = 0; i < 8; i++) scaler.sample(30, i * 100);
    expect(scaler.scale).toBeLessThan(1.0);
    expect(appliedScale).toBe(scaler.scale);

    const lowered = scaler.scale;
    // Simulate 16 fast frames (8ms < 16.67ms * 0.8) -> recovers cleanly
    for (let i = 0; i < 16; i++) scaler.sample(8, 2000 + i * 100);
    expect(scaler.scale).toBeGreaterThan(lowered);
  });
});

describe('Ray Tracing Baked In: Hybrid GPU BVH + GPU LightMapper + Tree-Shaking', () => {
  it('builds a GPU BVH and exposes TSL ray-traced shadow & RTAO nodes', async () => {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
    scene.add(box, floor);

    const found = collectTraceableMeshes(scene);
    expect(found.length).toBe(2);

    const rt = await createRayTracedLighting(scene, { shadowSamples: 2, aoSamples: 4 });
    expect(rt.bvhData).toBeTruthy();
    expect(rt.meshes.length).toBe(2);
    expect(rt.shadowNode()).toBeTruthy();
    expect(rt.aoNode()).toBeTruthy();
    const sun = new THREE.DirectionalLight();
    expect(rt.createContextNode({ sun })).toBeTruthy();
    rt.update(new THREE.Vector3(0, 1, 0), 5);
    expect(rt.uniforms.frame.value).toBe(5);
    rt.dispose();
  });

  it('packs non-overlapping uv1 lightmap atlases and initializes GPU LightMapper handle', () => {
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    const res = ensureLightmapUVs([m1, m2]);
    expect(res.packed).toBe(2);
    expect(m1.geometry.attributes.uv1).toBeTruthy();
    expect(m2.geometry.attributes.uv1).toBeTruthy();

    const scene = new THREE.Scene();
    scene.add(m1, m2);
    const lm = createGPULightMapper({ renderer: {}, scene, meshes: [m1, m2], size: 128 });
    expect(lm.meshes.length).toBe(2);
    expect(lm.samples).toBe(0);
    lm.dispose();
  });

  it('keeps src/index.js free of static three-gpu-pathtracer imports for tree-shaking', () => {
    const idxSrc = readFileSync(resolve(PKG_ROOT, 'src/index.js'), 'utf8');
    expect(idxSrc).not.toMatch(/export\s*\{[^}]*\}\s*from\s*['"]\.\/pathtraced\.js['"]/);
    expect(idxSrc).not.toMatch(/from\s*['"]three-gpu-pathtracer/);
  });
});

describe('Bucket 2 & 4: Diagnostics, 16-Sampler Doctor, Debug Views & prepareGLTF', () => {
  it('audits material sampler budgets and toggles all debug views cleanly', () => {
    const scene = new THREE.Scene();
    const dummyTex = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const healthyMat = new THREE.MeshStandardMaterial({ name: 'healthy', map: dummyTex(), normalMap: dummyTex() });
    const heavyMat = new THREE.MeshPhysicalMaterial({
      name: 'too-many-samplers',
      map: dummyTex(), normalMap: dummyTex(), roughnessMap: dummyTex(), metalnessMap: dummyTex(),
      aoMap: dummyTex(), emissiveMap: dummyTex(), lightMap: dummyTex(), bumpMap: dummyTex(),
      displacementMap: dummyTex(), alphaMap: dummyTex(), clearcoatMap: dummyTex(), clearcoatNormalMap: dummyTex(),
      clearcoatRoughnessMap: dummyTex(), iridescenceMap: dummyTex(), transmissionMap: dummyTex(),
      thicknessMap: dummyTex(), sheenColorMap: dummyTex(),
    });
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), healthyMat);
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), heavyMat);
    scene.add(m1, m2);

    const report = inspectMaterials(scene, { maxSamplers: 16 });
    expect(report.totalMaterials).toBe(2);
    expect(report.ok).toBe(false);
    expect(report.overBudget).toBe(1);
    expect(report.materials[0].name).toBe('too-many-samplers');

    const dv = createDebugViewController(scene);
    for (const mode of dv.modes) {
      expect(dv.setMode(mode)).toBe(mode);
    }
    dv.setMode('lit');
    expect(scene.overrideMaterial).toBeNull();
    expect(m1.material).toBe(healthyMat);
    expect(m2.material).toBe(heavyMat);
    dv.dispose();
  });

  it('auto-upgrades glTF materials (glass, water) and lists opaque meshes via prepareGLTF', () => {
    const root = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshStandardMaterial({ name: 'stone_wall' }));
    const windowMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshStandardMaterial({ name: 'cathedral_glass' }));
    const poolMesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial({ name: 'courtyard_water' }));
    root.add(wall, windowMesh, poolMesh);

    const env = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const res = prepareGLTF({ scene: root }, null, { env });
    expect(res.staticMeshes).toContain(wall);
    expect(wall.material.envMap).toBe(env);
    expect(wall.material.userData.trace).toBeTruthy();
    expect(res.upgradedMaterials.map((u) => u.kind).sort()).toEqual(['glass', 'water']);
    expect(windowMesh.material.isMeshPhysicalNodeMaterial).toBe(true);
    expect(poolMesh.material.isMeshPhysicalNodeMaterial).toBe(true);
  });
});

describe('Interactive showcase systems: Storm, Rain Ripples, Tour, Sun Tilt & Torch', () => {
  it('ramps global wetness, spawns GPU rain streaks, and fires lightning pulses', () => {
    const scene = new THREE.Scene();
    const ctx = createLightingContext();
    const storm = createStormSystem(scene, { rainCount: 64, context: ctx });
    expect(storm.enabled).toBe(false);
    expect(storm.rainMesh.visible).toBe(false);

    storm.setEnabled(true);
    storm.triggerLightning();
    for (let i = 0; i < 30; i++) storm.update(0.05);
    expect(storm.rainMesh.visible).toBe(true);
    expect(ctx.surface.wet.value).toBeGreaterThan(0.5);
    expect(ctx.surface.rain.value).toBeGreaterThan(0.5);

    storm.setEnabled(false);
    for (let i = 0; i < 120; i++) storm.update(0.1);
    expect(ctx.surface.rain.value).toBe(0);
    expect(storm.rainMesh.visible).toBe(false);

    storm.triggerLightning();
    storm.update(0.05);
    expect(storm.lightningLight.intensity).toBeGreaterThan(0);
    storm.dispose();
  });

  it('generates procedural puddle rain ripples, steps Auto-Tour, tilts sun, and aims handheld torch', () => {
    const spills = createSpills([{ id: 'r1', at: [0, 0, 0], scale: 2 }]);
    expect(spills.ripples(vec2(1, 2), float(0.8))).toBeTruthy();

    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    cam.position.set(0, 2, 5);
    cam.lookAt(0, 1, 0);
    cam.updateMatrixWorld();

    const torch = createFlashlight(scene, { intensity: 80 });
    expect(torch.light.intensity).toBe(0);
    expect(torch.toggle()).toBe(true);
    torch.update(cam, 0.016);
    expect(torch.light.intensity).toBe(80);
    torch.dispose();

    const ctx = createLightingContext();
    const fakeSky = makeFakeSky();
    const daylight = createDaylight({ sky: fakeSky, renderer: { toneMappingExposure: 1 }, hour: 12, minutes: 0, context: ctx });
    const startTilt = daylight.tilt;
    daylight.setTilt(startTilt + 0.3, { refreshEnv: false });
    expect(daylight.tilt).toBeCloseTo(startTilt + 0.3);

    const controls = { target: new THREE.Vector3(0, 1, 0) };
    const tour = createTourController({
      camera: cam,
      controls,
      daylight,
      cameras: {
        a: { pos: [0, 2, 5], target: [0, 1, 0] },
        b: { pos: [6, 3, 2], target: [0, 1.5, -1] },
      },
    });
    expect(tour.start()).toBe(true);
    tour.update(0.5);
    expect(cam.position.x).toBeGreaterThan(0);
    expect(tour.stop()).toBe(false);
    expect(tour.active).toBe(false);
  });
});

describe('3D procedural starfield & original sky dome', () => {
  it('rejection-samples frustum stars strictly inside sin(fov) * (cameraDistance + z) bounds', () => {
    const fov = Math.PI / 4;
    const cameraDistance = 120;
    const starDistance = { min: 400, max: 1800 };
    const stars = generateStarCatalog({ count: 300, mode: 'frustum', fov, cameraDistance, starDistance, seed: 42 });
    expect(stars.length).toBe(300);
    for (const s of stars) {
      expect(s.z).toBeGreaterThanOrEqual(starDistance.min);
      expect(s.z).toBeLessThanOrEqual(starDistance.max);
      const xyLimit = Math.sin(fov) * (cameraDistance + s.z);
      expect(Math.abs(s.x)).toBeLessThanOrEqual(xyLimit + 1e-6);
      expect(Math.abs(s.y)).toBeLessThanOrEqual(xyLimit + 1e-6);
      expect(s.color.length).toBe(3);
    }
  });

  it('builds a 3D dome starfield and attaches it to createSky() cleanly', () => {
    const single = generateStar({ mode: 'dome', starDistance: { min: 1000, max: 3000 } });
    const dist = Math.hypot(single.x, single.y, single.z);
    expect(dist).toBeGreaterThanOrEqual(999);
    expect(dist).toBeLessThanOrEqual(3001);

    const scene = new THREE.Scene();
    const sf = createStarfield(scene, { count: 256, mode: 'dome' });
    expect(sf.sprite.count).toBe(256);
    expect(sf.material.positionNode).toBeTruthy();
    expect(sf.material.colorNode).toBeTruthy();
    sf.dispose();

    const skyScene = new THREE.Scene();
    const sky = createSky(skyScene, {}, undefined, QUALITY_PRESETS.low);
    expect(sky.starfield).toBeTruthy();
    expect(sky.starfield.count).toBeGreaterThan(1000);
    expect(sky.atmosphere.hole).toBeUndefined();
    sky.dispose();
  });
});
