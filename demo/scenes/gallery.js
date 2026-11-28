// Scene 3: Sunlit Atrium & Materials Studio — LTC Area Lights, Subsurface Trio, Optical Glass, Chrome & GI/SSR Showcase
// Highlights: architectural skylight slats throwing dramatic sun bars, 3 studio LTC RectAreaLight softboxes,
// 3 distinct subsurface-scattering sculptures (alabaster, jade, red wax), refractive glass prism & water pool,
// roughness-to-chrome calibration spheres (ideal for toggling SSR, SSGI, DoF, and Path Tracing).
import * as THREE from 'three/webgpu';
import { lights, positionWorld, normalMap, vec4, float, texture } from 'three/tsl';
import {
  createAreaLight,
  makeSpotCookieTexture,
  createSpotLightPool,
  createSpotLightController,
  createLightingVolumes,
  createVolumetricFogVolume,
  groundReflect,
  makeVariationTexture,
  createLayeredSurfaceMaterial,
  createWaterMaterial,
  createGlassMaterial,
  createSubsurfaceMaterial,
} from '../../src/index.js';
import { makeProceduralPBR, makeWeatheredBox } from '../textures.js';

export const GALLERY_META = {
  id: 'gallery',
  name: 'Materials Atrium',
  tagline: '3 LTC softboxes · alabaster/jade/wax SSS · optical glass · chrome & roughness calibration',
  defaultHour: 10.6,
  defaultWeather: 'blue',
  cameras: {
    wide: { label: 'Atrium Wide', pos: [0.5, 3.4, 11.2], target: [0, 1.7, -1.5] },
    sss: { label: 'SSS Trio', pos: [-2.8, 2.0, 3.4], target: [-2.2, 1.5, -2.5] },
    refract: { label: 'Glass & Chrome', pos: [5.4, 2.1, 4.0], target: [2.2, 1.3, -1.2] },
    softbox: { label: 'LTC Softboxes', pos: [-6.5, 2.6, 7.0], target: [1.0, 2.4, -3.5] },
  },
};

export function buildGalleryScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights = [] }) {
  const hemi = new THREE.HemisphereLight('#dce8f8', '#786e65', 0.8);
  scene.add(hemi);

  // Three studio LTC RectAreaLight softboxes (warm key, cool fill, magenta rim)
  const keyArea = createAreaLight(scene, {
    colour: '#ffe1be', intensity: 14, width: 4.5, height: 1.6,
    position: [-6.2, 3.8, -1.5], lookAt: [0, 1.2, -1.5], panel: true, panelGlow: 3.4,
  });
  const fillArea = createAreaLight(scene, {
    colour: '#a8d8ff', intensity: 10, width: 4.5, height: 1.6,
    position: [6.2, 3.8, -1.5], lookAt: [0, 1.2, -1.5], panel: true, panelGlow: 3.0,
  });
  const rimArea = createAreaLight(scene, {
    colour: '#ff8cc8', intensity: 9, width: 5.5, height: 0.9,
    position: [0, 4.4, -6.2], lookAt: [0, 1.2, 0], panel: true, panelGlow: 3.6,
  });

  const spotPool = createSpotLightPool(scene, { count: 1, shadowCount: 1, shadowMapSize: 1024 });
  const windowCookie = makeSpotCookieTexture({ kind: 'window', size: 256 });
  let spotEnabled = true;
  const spotCtrl = createSpotLightController({
    pool: spotPool,
    sources: [{
      at: new THREE.Vector3(0, 6.8, 3.2),
      target: new THREE.Vector3(0, 1.0, -2.2),
      colour: new THREE.Color('#fff1dc'),
      strength: 42,
      reach: 24,
      angle: Math.PI / 4.5,
      penumbra: 0.5,
      map: windowCookie,
      gain: () => (spotEnabled ? 1 : 0),
    }],
    context: ctx,
  });

  const dynamicLights = lights([sky.sun, hemi, keyArea.light, fillArea.light, rimArea.light, ...spotPool, ...extraLights]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun, ...extraLights]) };

  const variation = makeVariationTexture(256);
  const travertine = makeProceduralPBR({ baseHex: '#ded7cb', mortarHex: '#b8aea0', rough: 0.68, scale: 4, pattern: 'grid' });
  const slate = makeProceduralPBR({ baseHex: '#3f444d', mortarHex: '#252930', rough: 0.35, scale: 6, pattern: 'grid' });

  const wallMat = createLayeredSurfaceMaterial({
    name: 'atrium-travertine',
    layerA: { ...travertine, tile: 3.0 },
    variation,
    quality,
    env,
    lightSets,
    config: { grimeAmount: 0.12, dustAmount: 0.08, variationTone: 0.06 },
    context: ctx,
  });

  const stillMeshes = [];
  const addArch = (w, h, d, x, y, z, mat = wallMat) => {
    const m = new THREE.Mesh(makeWeatheredBox(w, h, d, 0.5), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    stillMeshes.push(m);
    return m;
  };

  // Gallery back wall, side walls, and slatted skylight pergola roof
  addArch(16, 6.2, 0.8, 0, 3.1, -6.8);
  addArch(0.8, 6.2, 13, -7.2, 3.1, -0.5);
  addArch(0.8, 6.2, 13, 7.2, 3.1, -0.5);
  for (let z = -5.5; z <= 4.5; z += 2.0) addArch(15.2, 0.38, 0.42, 0, 6.2, z);

  // Pedestals for the 3 SSS sculptures
  addArch(1.3, 0.9, 1.3, -3.6, 0.45, -2.5);
  addArch(1.3, 0.9, 1.3, -1.8, 0.45, -2.5);
  addArch(1.3, 0.9, 1.3, 0.0, 0.45, -2.5);
  // Pedestal for refractive glass cluster
  addArch(1.8, 0.7, 1.8, 2.8, 0.35, -2.2);

  // 3 Subsurface Scattering Sculptures: Alabaster, Emerald Jade, Crimson Wax
  const sssConfigs = [
    { x: -3.6, name: 'sss-alabaster', colour: '#f3e5d8', scatterColor: '#ff7a42', roughness: 0.34, scale: 1.0 },
    { x: -1.8, name: 'sss-jade', colour: '#3e8c72', scatterColor: '#54ffae', roughness: 0.26, scale: 1.1 },
    { x: 0.0, name: 'sss-wax', colour: '#c94338', scatterColor: '#ff5226', roughness: 0.46, scale: 1.2 },
  ];
  const sculptures = sssConfigs.map((cfg) => {
    const mat = createSubsurfaceMaterial({ name: cfg.name, env, lightSets, config: cfg, context: ctx });
    const mesh = new THREE.Mesh(new THREE.TorusKnotGeometry(0.38, 0.13, 96, 20), mat);
    mesh.position.set(cfg.x, 1.55, -2.5);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  });

  // Optical glass prism + refractive sphere
  const glassPrism = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.42, 1.8, 6),
    createGlassMaterial({ name: 'atrium-prism', colour: '#f2fbff', attenuationColor: '#98dcff', ior: 1.58, dispersion: 0.3, env, lightSets }),
  );
  glassPrism.position.set(2.5, 1.6, -2.4);
  glassPrism.castShadow = true;
  scene.add(glassPrism);

  const glassOrb = new THREE.Mesh(
    new THREE.SphereGeometry(0.44, 32, 24),
    createGlassMaterial({ name: 'atrium-lens', colour: '#fff8f0', attenuationColor: '#ffd4a8', ior: 1.48, thickness: 0.9, env, lightSets }),
  );
  glassOrb.position.set(3.3, 1.14, -1.8);
  glassOrb.castShadow = true;
  scene.add(glassOrb);

  // Metallic roughness calibration row (ideal for testing SSR, PMREM IBL & Path Tracing)
  const calibSpheres = [];
  for (let i = 0; i < 5; i++) {
    const r = 0.06 + i * 0.2;
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 32, 24),
      new THREE.MeshStandardNodeMaterial({ color: i % 2 === 0 ? '#e8e2d8' : '#d8a65a', roughness: r, metalness: 0.95, envMap: env, lightsNode: dynamicLights }),
    );
    m.position.set(-3.2 + i * 1.6, 0.62, 1.8);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    calibSpheres.push(m);
  }

  // Shallow reflecting water trough along the right side
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(2.4, 7.0).rotateX(-Math.PI / 2),
    createWaterMaterial({ name: 'atrium-water', env, lightSets, config: { waveHeight: 0.012, waveSpeed: 0.3 }, context: ctx }),
  );
  water.position.set(5.2, 0.06, -0.8);
  scene.add(water);

  // Polished dark slate floor with planar reflection across the gallery
  const floorMat = new THREE.MeshStandardNodeMaterial({ name: 'atrium-floor' });
  const fUV = positionWorld.xz.div(3.0);
  const fAlb = texture(slate.albedo, fUV).bias(ctx.mip.bias);
  const fNrm = texture(slate.normal, fUV).bias(ctx.mip.bias);
  const fOrm = texture(slate.ormh, fUV).bias(ctx.mip.bias);
  floorMat.colorNode = vec4(fAlb.rgb, 1);
  floorMat.roughnessNode = fOrm.g.mul(0.55);
  floorMat.metalnessNode = float(0.15);
  floorMat.normalNode = normalMap(fNrm.rgb);
  floorMat.lightsNode = dynamicLights;
  floorMat.envMap = env;
  floorMat.userData.reflect = groundReflect({ pool: float(0.55), wet: float(0.35), relief: fNrm, context: ctx });
  floorMat.userData.trace = { map: slate.albedo, normalMap: slate.normal, roughness: 0.22, metalness: 0.15 };

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120).rotateX(-Math.PI / 2), floorMat);
  floor.receiveShadow = true;
  scene.add(floor);

  const volumes = createLightingVolumes({
    zones: [{ id: 'atrium-interior', box: [-7, 0, -6.5, 7, 6, 5.5], fade: 2.5, exposure: 1.06, fogDensityScale: 0.25 }],
  });

  const dustVolume = createVolumetricFogVolume({
    size: [14, 6.2, 12],
    position: [0, 3.1, -0.8],
    colour: '#f7e4cc',
    config: { steps: 20, density: 0.055, scattering: 1.0, noiseScale: 0.14, noiseSpeed: 0.04, heightFade: 0.2 },
    lightsNode: lights([sky.sun, ...spotPool]),
  });
  if (volumetricScene) volumetricScene.add(dustVolume.mesh);

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, floor],
    glowingMeshes: [keyArea.panel, fillArea.panel, rimArea.panel].filter(Boolean),
    mirrorMoving: [sky.dome, ...sculptures, ...calibSpheres, glassPrism, glassOrb],
    mirrorLamps: [],
    mirrorSpots: [{ at: [0, -1], radius: 9 }],
    mirrorPlane: 0,
    volumetricVolumes: [dustVolume],
    volumes,
    onAreaLightToggle: (on) => {
      keyArea.setIntensity(on ? 14 : 0); if (keyArea.panel) keyArea.panel.visible = on;
      fillArea.setIntensity(on ? 10 : 0); if (fillArea.panel) fillArea.panel.visible = on;
      rimArea.setIntensity(on ? 9 : 0); if (rimArea.panel) rimArea.panel.visible = on;
    },
    onSpotLightToggle: (on) => { spotEnabled = on; },
    update(t, dt, camera, contactGroup) {
      sculptures.forEach((s, i) => { s.rotation.y = t * (0.35 + i * 0.08); });
      glassPrism.rotation.y = t * 0.25;
      contactGroup.begin();
      calibSpheres.forEach((s) => contactGroup.add(s.position.x, 0, s.position.z, 0.52, s.position.y - 0.42));
      spotCtrl.update(camera, dt, 1);
    },
  };
}
