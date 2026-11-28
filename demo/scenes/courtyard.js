// Scene 1: Desert Courtyard — Hero Outdoor + Hybrid Lighting Showcase
// Highlights: layered POM/tiling-break walls, procedural oil spills with MRT planar reflections,
// LTC RectAreaLight panel, shadow-casting cookie SpotLight, translucent SSS alabaster sculpture,
// refractive water basin & glass monolith, wind-swaying grass tufts, colonnade lighting volume,
// and full 24h day/dusk/night + Sagittarius A* sky.
import * as THREE from 'three/webgpu';
import { lights, positionWorld, normalMap, mix, vec3, vec4, float, texture, normalize, cameraPosition } from 'three/tsl';
import {
  createLampPools,
  createLampPoolController,
  createAreaLight,
  makeSpotCookieTexture,
  createSpotLightPool,
  createSpotLightController,
  createLightingVolumes,
  groundReflect,
  setInstanceWind,
  makeVariationTexture,
  createLayeredSurfaceMaterial,
  createEmissiveMaterial,
  createFoliageMaterial,
  FOLIAGE_PRESETS,
  createSpills,
  SPILLS,
  createWaterMaterial,
  createGlassMaterial,
  createSubsurfaceMaterial,
} from '../../src/index.js';
import { makeProceduralPBR, makeGrassTexture, buildGrassTuftGeometry, makeWeatheredBox } from '../textures.js';

export const COURTYARD_META = {
  id: 'courtyard',
  name: 'Desert Courtyard',
  tagline: 'Layered POM walls · oil spill mirror · LTC area light · cookie spot · SSS & water',
  defaultHour: 14.3,
  defaultWeather: 'haze',
  cameras: {
    courtyard: { label: 'Courtyard', pos: [11.5, 4.1, 13.0], target: [0, 2.0, -0.5] },
    puddle: { label: 'Mirror', pos: [2.2, 1.35, 6.4], target: [-0.2, 0.8, -1.8] },
    materials: { label: 'SSS & Water', pos: [7.6, 2.4, 5.2], target: [4.2, 1.4, -0.4] },
    sky: { label: 'Night Sky', pos: [7.5, 2.1, 9.5], target: [-1.0, 7.5, -14.0], hour: 0.5 },
  },
};

export function buildCourtyardScene({ scene, sky, env, quality, ctx }) {
  const hemi = new THREE.HemisphereLight('#f6cba4', '#7a5c46', 0.9);
  scene.add(hemi);

  const pools = createLampPools(scene, quality.lampLights);
  const area = createAreaLight(scene, {
    colour: '#ffd6a3', intensity: 10, width: 3.4, height: 1.0,
    position: [-6.65, 3.6, -2.0], lookAt: [0, 1.4, -2.0], panel: true, panelGlow: 3.8,
  });
  const spotPool = createSpotLightPool(scene, { count: 1, shadowCount: 1, shadowMapSize: 1024 });
  const cookieTex = makeSpotCookieTexture({ kind: 'grate', size: 256 });
  const spotTarget = new THREE.Vector3(4.5, 1.2, 0.2);
  let spotEnabled = true;
  const spotCtrl = createSpotLightController({
    pool: spotPool,
    sources: [{
      at: new THREE.Vector3(1.5, 5.2, -3.1),
      target: spotTarget,
      colour: new THREE.Color('#ffe0b8'),
      strength: 45,
      reach: 22,
      angle: Math.PI / 5.5,
      penumbra: 0.45,
      map: cookieTex,
      gain: () => (spotEnabled ? 1 : 0),
    }],
    context: ctx,
  });

  const dynamicLights = lights([sky.sun, hemi, area.light, ...spotPool, ...pools.dynamic, ...pools.baked]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun]) };

  const variation = makeVariationTexture(256);
  const plaster = makeProceduralPBR({ baseHex: '#d9c3a5', mortarHex: '#8d735a', rough: 0.84, scale: 6 });
  const stone = makeProceduralPBR({ baseHex: '#967c63', mortarHex: '#4f4034', rough: 0.75, scale: 4 });
  const earth = makeProceduralPBR({ baseHex: '#a98967', mortarHex: '#5e4835', rough: 0.9, scale: 10 });

  const wallMat = createLayeredSurfaceMaterial({
    name: 'courtyard-wall',
    layerA: { ...plaster, tile: 2.4 },
    layerB: { ...stone, tile: 2.0 },
    blendAmount: 0.18,
    variation,
    quality,
    env,
    lightSets,
    context: ctx,
  });

  const stillMeshes = [];
  const addBox = (w, h, d, x, y, z, mat = wallMat) => {
    const mesh = new THREE.Mesh(makeWeatheredBox(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    stillMeshes.push(mesh);
    return mesh;
  };

  addBox(16, 6.5, 1.2, 0, 3.25, -7);
  addBox(1.4, 5.5, 12, -7.5, 2.75, -1);
  for (let i = -2; i <= 2; i++) addBox(1.1, 4.8, 1.1, i * 3.2, 2.4, -3.5);
  addBox(15, 0.9, 1.4, 0, 5.1, -3.5);
  addBox(1.6, 1.0, 1.6, 4.6, 0.5, 1.1);
  addBox(3.4, 0.42, 0.24, 4.3, 0.21, -2.1);
  addBox(3.4, 0.42, 0.24, 4.3, 0.21, -0.3);
  addBox(0.24, 0.42, 1.6, 2.72, 0.21, -1.2);
  addBox(0.24, 0.42, 1.6, 5.88, 0.21, -1.2);

  const sssMat = createSubsurfaceMaterial({
    name: 'alabaster-sss', env, lightSets,
    config: { colour: '#f2dfd0', scatterColor: '#ff6e3a', roughness: 0.34, scale: 1.0 },
    context: ctx,
  });
  const sculpture = new THREE.Mesh(new THREE.TorusKnotGeometry(0.42, 0.14, 96, 20), sssMat);
  sculpture.position.set(4.6, 1.62, 1.1);
  sculpture.castShadow = sculpture.receiveShadow = true;
  scene.add(sculpture);

  const monolith = new THREE.Mesh(new THREE.BoxGeometry(0.55, 2.2, 0.55), createGlassMaterial({ name: 'optical-glass', env, lightSets }));
  monolith.position.set(6.5, 1.1, -1.2);
  monolith.rotation.y = 0.42;
  monolith.castShadow = true;
  scene.add(monolith);

  const waterMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.0, 1.6).rotateX(-Math.PI / 2),
    createWaterMaterial({ name: 'basin-water', env, lightSets, context: ctx }),
  );
  waterMesh.position.set(4.3, 0.34, -1.2);
  scene.add(waterMesh);

  const neonPink = createEmissiveMaterial({ name: 'neon-pink', colour: '#ff42a1', glow: 6.5, context: ctx });
  const neonCyan = createEmissiveMaterial({ name: 'neon-cyan', colour: '#2ee7ff', glow: 6.0, context: ctx });
  const neonWarm = createEmissiveMaterial({ name: 'lamp-warm', colour: '#ffb868', glow: 5.5, context: ctx });
  const glowingMeshes = [];
  const addBar = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    scene.add(m);
    glowingMeshes.push(m);
  };
  addBar(4.2, 0.14, 0.14, -1.6, 4.3, -2.75, neonPink);
  addBar(3.6, 0.14, 0.14, 3.2, 3.6, -2.75, neonCyan);
  addBar(0.16, 3.0, 0.16, -6.7, 2.2, 1.2, neonWarm);

  const grassPlaces = [
    [-6.2, 0, -5.0], [-5.8, 0, -3.1], [-6.3, 0, -0.5], [-6.1, 0, 3.4], [-5.5, 0, 4.4],
    [2.8, 0, 2.4], [3.5, 0, 2.9], [6.4, 0, 0.6], [6.9, 0, 1.6], [7.2, 0, -2.4],
    [-4.8, 0, -5.8], [5.2, 0, -5.6], [7.8, 0, -4.6], [-2.2, 0, 5.2], [4.6, 0, 4.9],
  ].map(([x, y, z], i) => ({ at: [x, y, z], rot: i * 1.13, scale: 0.75 + ((i * 37) % 10) * 0.05 }));
  const grassGeom = buildGrassTuftGeometry();
  setInstanceWind(grassGeom, grassPlaces);
  const plantInfo = new Float32Array(grassPlaces.length * 4);
  grassPlaces.forEach((p, i) => { plantInfo[i * 4] = 1; plantInfo[i * 4 + 1] = p.scale; plantInfo[i * 4 + 2] = p.at[1]; });
  grassGeom.setAttribute('plantInfo', new THREE.InstancedBufferAttribute(plantInfo, 4));
  const grassMesh = new THREE.InstancedMesh(
    grassGeom,
    createFoliageMaterial({ name: 'courtyard-grass', albedo: makeGrassTexture(), preset: FOLIAGE_PRESETS.grass, sunDir: sky.sunDir, lightSets, sway: quality.wind, context: ctx }),
    grassPlaces.length,
  );
  const dummy = new THREE.Object3D();
  grassPlaces.forEach((p, i) => { dummy.position.set(...p.at); dummy.rotation.set(0, p.rot, 0); dummy.scale.setScalar(p.scale); dummy.updateMatrix(); grassMesh.setMatrixAt(i, dummy.matrix); });
  grassMesh.castShadow = grassMesh.receiveShadow = true;
  scene.add(grassMesh);

  const spills = createSpills([
    { id: 'courtyard-main', at: [0.4, 0, 1.6], scale: 2.8, rot: 0.4 },
    { id: 'courtyard-side', at: [-3.4, 0, 2.4], scale: 1.9, rot: 1.7 },
  ]);
  const groundMat = new THREE.MeshStandardNodeMaterial({ name: 'courtyard-ground' });
  const gUV = positionWorld.xz.div(3.0);
  const gAlb = texture(earth.albedo, gUV).bias(ctx.mip.bias);
  const gNrm = texture(earth.normal, gUV).bias(ctx.mip.bias);
  const gOrm = texture(earth.ormh, gUV).bias(ctx.mip.bias);
  const sp = spills.field(positionWorld.xz, gOrm.a);
  const facing = normalize(cameraPosition.sub(positionWorld)).y.clamp(0, 1);
  const stained = mix(gAlb.rgb, gAlb.rgb.mul(vec3(...SPILLS.stain)), sp.stain);
  groundMat.colorNode = vec4(mix(stained, vec3(...SPILLS.pool), sp.pool).add(spills.film(sp.thin, facing)), 1);
  groundMat.roughnessNode = mix(mix(gOrm.g, float(SPILLS.rough.stain), sp.stain), float(SPILLS.rough.pool), sp.pool);
  groundMat.metalnessNode = float(0);
  groundMat.normalNode = normalMap(mix(gNrm.rgb, vec3(0.5, 0.5, 1), sp.pool.mul(SPILLS.flat)));
  groundMat.lightsNode = dynamicLights;
  groundMat.envMap = env;
  groundMat.userData.reflect = groundReflect({ pool: sp.pool, wet: float(0), relief: gNrm, context: ctx });
  groundMat.userData.trace = { fromAbove: { span: 40, size: 1024, centre: [0, 0] }, roughness: 0.88, metalness: 0 };

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  scene.add(ground);

  const orb = new THREE.Mesh(
    new THREE.SphereGeometry(0.65, 32, 24),
    new THREE.MeshStandardNodeMaterial({ color: '#d8cfc4', roughness: 0.18, metalness: 0.9, envMap: env, lightsNode: dynamicLights }),
  );
  orb.position.set(2.2, 1.25, 0.8);
  orb.castShadow = true;
  scene.add(orb);

  const lamps = createLampPoolController({
    pools,
    sources: {
      dynamic: [
        { at: new THREE.Vector3(-1.6, 4.1, -2.2), colour: new THREE.Color('#ff42a1'), strength: 16, reach: 14 },
        { at: new THREE.Vector3(3.2, 3.4, -2.2), colour: new THREE.Color('#2ee7ff'), strength: 14, reach: 14 },
        { at: new THREE.Vector3(-6.1, 2.2, 1.2), colour: new THREE.Color('#ffb868'), strength: 12, reach: 12 },
      ],
      baked: [],
    },
    context: ctx,
  });

  const volumes = createLightingVolumes({
    zones: [{ id: 'colonnade-shade', box: [-7, 0, -6.5, 7, 5, -3.2], fade: 2.5, exposure: 1.18, fogDensityScale: 0.7 }],
  });

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, ground],
    glowingMeshes: [...glowingMeshes, ...(area.panel ? [area.panel] : [])],
    mirrorMoving: [sky.dome, orb, sculpture],
    mirrorLamps: pools.dynamic,
    mirrorSpots: spills.spots(),
    mirrorPlane: 0,
    volumes,
    onAreaLightToggle: (on) => { area.setIntensity(on ? 10 : 0); if (area.panel) area.panel.visible = on; },
    onSpotLightToggle: (on) => { spotEnabled = on; },
    update(t, dt, camera, contactGroup) {
      const orbX = Math.cos(t * 0.7) * 2.2;
      const orbZ = Math.sin(t * 0.7) * 1.4 + 0.8;
      const orbY = 1.25 + Math.sin(t * 1.9) * 0.35;
      orb.position.set(orbX, orbY, orbZ);
      sculpture.rotation.y = t * 0.35;
      spotTarget.set(4.5 + Math.sin(t * 0.5) * 1.4, 1.0, 0.8 + Math.cos(t * 0.5) * 1.0);
      contactGroup.begin();
      contactGroup.add(orbX, 0, orbZ, 0.85, orbY - 0.65);
      lamps.update(camera, dt);
      spotCtrl.update(camera, dt, 1);
    },
  };
}
