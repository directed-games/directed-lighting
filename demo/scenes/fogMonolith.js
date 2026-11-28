// Scene 1 (DEFAULT): Volumetric Fog Sanctuary — Inspired by Marmoset Toolbag's iconic fog showcase
// Highlights: dense 3D raymarched volumetric fog (`VolumeNodeMaterial` half-res denoised pass) +
// wind-driven ground height fog, sharp golden shadow-casting volumetric spotlight beam slicing through
// cool misty air onto a weathered bronze monolith, ancient stone archways framing the fog depth,
// wet reflective courtyard stone, glowing ground braziers, and a swaying wind-blown hero tree in the mist.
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
  createVolumetricFogVolume,
  groundReflect,
  setInstanceWind,
  makeVariationTexture,
  createLayeredSurfaceMaterial,
  createEmissiveMaterial,
  createFoliageMaterial,
  FOLIAGE_PRESETS,
  createSpills,
  SPILLS,
} from '../../src/index.js';
import { makeProceduralPBR, makeGrassTexture, buildGrassTuftGeometry, makeWeatheredBox } from '../textures.js';
import { createProceduralTree } from '../tree.js';

export const FOG_MONOLITH_META = {
  id: 'fog-monolith',
  name: 'Volumetric Fog',
  tagline: '3D raymarched volumetric fog · shadowed spotlight cone · drifting wind mist · swaying tree',
  defaultHour: 18.15,
  defaultWeather: 'haze',
  defaultFogScale: 2.2,
  cameras: {
    hero: { label: 'Fog Showcase', pos: [9.5, 2.8, 12.8], target: [0.0, 2.5, -1.5] },
    shafts: { label: 'Light Shafts', pos: [-9.2, 2.4, 7.2], target: [0.8, 2.6, -1.5] },
    tree: { label: 'Swaying Tree', pos: [1.5, 2.4, 9.8], target: [-6.4, 3.3, -2.5] },
    night: { label: 'Night Mist', pos: [8.4, 2.1, 10.5], target: [0.0, 2.8, -2.0], hour: 0.4 },
  },
};

export function buildFogMonolithScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights = [] }) {
  const hemi = new THREE.HemisphereLight('#7894b8', '#2a2220', 0.65);
  scene.add(hemi);

  const pools = createLampPools(scene, { dynamic: Math.max(4, (quality.lampLights && quality.lampLights.dynamic) || 4), baked: 0 });
  // Cool atmospheric rim area light from behind the archway
  const rimArea = createAreaLight(scene, {
    colour: '#6ea8e8', intensity: 12, width: 5.0, height: 2.2,
    position: [0, 4.2, -10.5], lookAt: [0, 1.5, 0], panel: false,
  });

  // Hero shadow-casting volumetric SpotLight carving a crisp warm beam through the fog onto the monolith
  const spotPool = createSpotLightPool(scene, { count: 2, shadowCount: 2, shadowMapSize: 1024 });
  const grateCookie = makeSpotCookieTexture({ kind: 'soft', size: 256 });
  const spotTarget = new THREE.Vector3(0, 1.4, -1.2);
  let spotEnabled = true;
  const spotCtrl = createSpotLightController({
    pool: spotPool,
    sources: [
      {
        at: new THREE.Vector3(4.8, 8.8, 3.6),
        target: spotTarget,
        colour: new THREE.Color('#ffd39e'),
        strength: 120,
        reach: 32,
        angle: Math.PI / 5.2,
        penumbra: 0.55,
        map: grateCookie,
        gain: () => (spotEnabled ? 1 : 0),
      },
      {
        at: new THREE.Vector3(-7.5, 7.6, -5.5),
        target: new THREE.Vector3(-4.5, 2.0, -2.0),
        colour: new THREE.Color('#6db4ff'),
        strength: 75,
        reach: 28,
        angle: Math.PI / 4.5,
        penumbra: 0.6,
        gain: () => (spotEnabled ? 1 : 0),
      },
    ],
    context: ctx,
  });

  const dynamicLights = lights([sky.sun, hemi, rimArea.light, ...spotPool, ...pools.dynamic, ...extraLights]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun, ...extraLights]) };

  // 3D raymarched volumetric fog volume enveloping the archways, monolith, and tree!
  const volFog = createVolumetricFogVolume({
    size: [28, 10, 28],
    position: [0, 4.6, -2.0],
    colour: '#c2d6e8',
    config: { steps: 28, density: 0.16, scattering: 1.35, noiseScale: 0.13, noiseSpeed: 0.12, heightFade: 0.45 },
    lightsNode: lights([sky.sun, ...spotPool, ...pools.dynamic, ...extraLights]),
  });
  if (volumetricScene) volumetricScene.add(volFog.mesh);

  const variation = makeVariationTexture(256);
  const stone = makeProceduralPBR({ baseHex: '#6c7078', mortarHex: '#353840', rough: 0.8, scale: 5, pattern: 'brick' });
  const moss = makeProceduralPBR({ baseHex: '#465446', mortarHex: '#232b24', rough: 0.9, scale: 6, pattern: 'rock' });
  const paving = makeProceduralPBR({ baseHex: '#4c4f57', mortarHex: '#23262c', rough: 0.72, scale: 8, pattern: 'grid' });

  const archMat = createLayeredSurfaceMaterial({
    name: 'sanctuary-stone',
    layerA: { ...stone, tile: 2.8 },
    layerB: { ...moss, tile: 2.4 },
    blendAmount: 0.22,
    variation,
    quality,
    env,
    lightSets,
    config: { grime: [0.22, 0.25, 0.24], grimeAmount: 0.45, dust: [0.4, 0.44, 0.42], dustAmount: 0.2 },
    context: ctx,
  });

  const stillMeshes = [];
  const addStone = (w, h, d, x, y, z, rotY = 0) => {
    const m = new THREE.Mesh(makeWeatheredBox(w, h, d, 1.4), archMat);
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    stillMeshes.push(m);
    return m;
  };

  // Stepped dais under the hero monolith
  addStone(5.4, 0.35, 5.4, 0, 0.175, -1.2);
  addStone(3.4, 0.35, 3.4, 0, 0.525, -1.2);

  // Receding series of ancient stone arch portals creating layered fog-depth silhouettes
  for (const z of [-6.0, -12.5, -19.5]) {
    addStone(1.4, 6.8, 1.4, -4.4, 3.4, z);
    addStone(1.4, 6.8, 1.4, 4.4, 3.4, z);
    addStone(10.6, 1.15, 1.6, 0, 7.1, z);
  }
  // Flanking ruined stone wall piers
  addStone(1.2, 4.6, 1.2, -8.5, 2.3, 2.5, 0.12);
  addStone(1.2, 5.4, 1.2, 8.2, 2.7, -1.5, -0.08);
  addStone(1.4, 3.2, 4.5, 9.2, 1.6, -5.5, -0.2);

  // Central hero weathered bronze-and-obsidian monolith + orbiting glowing ring
  const monolithMat = new THREE.MeshStandardNodeMaterial({
    name: 'fog-monolith',
    color: '#3c3633',
    roughness: 0.28,
    metalness: 0.85,
    envMap: env,
    lightsNode: dynamicLights,
  });
  const monolith = new THREE.Mesh(new THREE.BoxGeometry(1.15, 3.8, 0.65), monolithMat);
  monolith.position.set(0, 2.6, -1.2);
  monolith.castShadow = monolith.receiveShadow = true;
  scene.add(monolith);
  stillMeshes.push(monolith);

  const ringGlow = createEmissiveMaterial({ name: 'monolith-halo', colour: '#ffb05c', glow: 7.5, context: ctx });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.045, 14, 64), ringGlow);
  ring.position.set(0, 3.1, -1.2);
  scene.add(ring);

  // Warm ground braziers illuminating the surrounding volumetric fog
  const emberGlow = createEmissiveMaterial({ name: 'fog-brazier', colour: '#ff8a36', glow: 7.0, context: ctx });
  const glowingMeshes = [ring];
  const lampSources = [{ at: new THREE.Vector3(0, 3.2, -0.6), colour: new THREE.Color('#ffb260'), strength: 16, reach: 14 }];
  for (const [bx, bz] of [[-3.4, 2.0], [3.4, 2.0], [-3.8, -5.0], [3.8, -5.0]]) {
    addStone(0.75, 0.9, 0.75, bx, 0.45, bz);
    const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 12), emberGlow);
    bowl.position.set(bx, 1.05, bz);
    scene.add(bowl);
    glowingMeshes.push(bowl);
    lampSources.push({ at: new THREE.Vector3(bx, 1.35, bz), colour: new THREE.Color('#ff8e3c'), strength: 14, reach: 13 });
  }

  // Sculptural wind-swaying Hero Tree standing in the misty courtyard
  const tree = createProceduralTree({
    scene,
    position: [-6.4, 0, -2.5],
    scale: 1.15,
    rotationY: 0.6,
    leafRGB: [68, 108, 62],
    highlightRGB: [122, 152, 86],
    sunDir: sky.sunDir,
    env,
    lightSets,
    wind: quality.wind,
    seed: 23,
    ctx,
  });

  // Wind-swaying grass tufts around the tree roots and stone piers
  const grassPlaces = [
    [-5.2, 0, -1.6], [-7.4, 0, -1.8], [-6.1, 0, -3.9], [-7.6, 0, -3.6], [-4.8, 0, -3.2],
    [-8.0, 0, 1.6], [7.2, 0, -0.8], [7.6, 0, -2.6], [4.9, 0, -5.2], [-5.2, 0, -5.4],
  ].map(([x, y, z], i) => ({ at: [x, y, z], rot: i * 1.27, scale: 0.85 + ((i * 29) % 8) * 0.08 }));
  const grassGeom = buildGrassTuftGeometry(1.0, 0.95);
  setInstanceWind(grassGeom, grassPlaces);
  const plantInfo = new Float32Array(grassPlaces.length * 4);
  grassPlaces.forEach((p, i) => { plantInfo[i * 4] = 1; plantInfo[i * 4 + 1] = p.scale; plantInfo[i * 4 + 2] = p.at[1]; });
  grassGeom.setAttribute('plantInfo', new THREE.InstancedBufferAttribute(plantInfo, 4));
  const grassMesh = new THREE.InstancedMesh(
    grassGeom,
    createFoliageMaterial({ name: 'fog-grass', albedo: makeGrassTexture({ tint: [74, 112, 64] }), preset: FOLIAGE_PRESETS.grass, sunDir: sky.sunDir, lightSets, sway: quality.wind, context: ctx }),
    grassPlaces.length,
  );
  const dummy = new THREE.Object3D();
  grassPlaces.forEach((p, i) => { dummy.position.set(...p.at); dummy.rotation.set(0, p.rot, 0); dummy.scale.setScalar(p.scale); dummy.updateMatrix(); grassMesh.setMatrixAt(i, dummy.matrix); });
  grassMesh.castShadow = grassMesh.receiveShadow = true;
  scene.add(grassMesh);

  // Damp reflective stone floor with misty rain puddles
  const spills = createSpills([
    { id: 'fog-p1', at: [0.8, 0, 3.6], scale: 3.4, rot: 0.5 },
    { id: 'fog-p2', at: [-2.6, 0, 4.4], scale: 2.6, rot: 1.9 },
  ]);
  const groundMat = new THREE.MeshStandardNodeMaterial({ name: 'sanctuary-floor' });
  const gUV = positionWorld.xz.div(3.2);
  const gAlb = texture(paving.albedo, gUV).bias(ctx.mip.bias);
  const gNrm = texture(paving.normal, gUV).bias(ctx.mip.bias);
  const gOrm = texture(paving.ormh, gUV).bias(ctx.mip.bias);
  const sp = spills.field(positionWorld.xz, gOrm.a);
  const facing = normalize(cameraPosition.sub(positionWorld)).y.clamp(0, 1);
  const stained = mix(gAlb.rgb, gAlb.rgb.mul(vec3(0.36, 0.38, 0.42)), sp.stain.max(ctx.surface.wet.mul(0.55)));
  groundMat.colorNode = vec4(mix(stained, vec3(0.02, 0.022, 0.028), sp.pool).add(spills.film(sp.thin, facing)), 1);
  groundMat.roughnessNode = mix(mix(gOrm.g, float(0.28), sp.stain.max(ctx.surface.wet.mul(0.75))), float(0.08), sp.pool);
  groundMat.metalnessNode = float(0.05);
  const ripple = spills.ripples(positionWorld.xz, sp.pool.mul(ctx.surface.rain));
  const poolNormal = vec3(float(0.5).add(ripple.x), float(0.5).add(ripple.y), float(1));
  groundMat.normalNode = normalMap(mix(gNrm.rgb, poolNormal, sp.pool.mul(0.95)));
  groundMat.lightsNode = dynamicLights;
  groundMat.envMap = env;
  groundMat.userData.reflect = groundReflect({ pool: sp.pool, wet: float(0.22), relief: gNrm, context: ctx });
  groundMat.userData.trace = { map: paving.albedo, normalMap: paving.normal, roughness: 0.45, metalness: 0.05 };

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  scene.add(ground);

  const lamps = createLampPoolController({ pools, sources: { dynamic: lampSources }, context: ctx });
  const volumes = createLightingVolumes({
    zones: [{ id: 'fog-sanctuary', box: [-10, 0, -18, 10, 8, 6], fade: 4.0, exposure: 1.08, fogDensityScale: 1.35 }],
  });

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, ground, tree.trunkMesh],
    glowingMeshes,
    mirrorMoving: [sky.dome, ring, tree.group],
    mirrorLamps: pools.dynamic,
    mirrorSpots: spills.spots(),
    mirrorPlane: 0,
    volumetricVolumes: [volFog],
    volumes,
    onAreaLightToggle: (on) => { rimArea.setIntensity(on ? 12 : 0); },
    onSpotLightToggle: (on) => { spotEnabled = on; },
    update(t, dt, camera, contactGroup) {
      ring.rotation.y = t * 0.45;
      ring.rotation.x = Math.sin(t * 0.35) * 0.35;
      spotTarget.set(Math.sin(t * 0.3) * 0.8, 1.4, -1.2 + Math.cos(t * 0.25) * 0.6);
      // Organic multi-frequency fire flicker on the 4 ground braziers
      for (let i = 1; i < lampSources.length; i++) {
        const ph = i * 2.13;
        lampSources[i].strength = 14 * (0.88 + 0.12 * Math.sin(t * 7.3 + ph) + 0.08 * Math.sin(t * 15.7 + ph * 1.9));
      }
      contactGroup.begin();
      contactGroup.add(-6.4, 0, -2.5, 1.8, 0, 0.55);
      lamps.update(camera, dt);
      spotCtrl.update(camera, dt, 1);
    },
  };
}
