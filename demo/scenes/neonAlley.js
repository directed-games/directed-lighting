// Scene 3: Neon Rain Alley — Night Lighting, Dynamic Point Pools, Wet Planar Mirror & Procedural Starfield
// Highlights: midnight atmosphere with 3D procedural starfield overhead, continuous wet puddle
// reflections down a narrow corridor, 6+ competing neon sources smoothly handed off across a fixed
// point-light pool, dual LTC neon storefront panels, IES sconces, slatted gobo SpotLight, and night 3D LUT bloom.
import * as THREE from 'three/webgpu';
import { lights, positionWorld, normalMap, mix, vec3, vec4, float, texture, normalize, cameraPosition } from 'three/tsl';
import {
  createLampPools,
  createLampPoolController,
  createAreaLight,
  makeSpotCookieTexture,
  createSpotLightPool,
  createSpotLightController,
  makeProceduralIESTexture,
  createIESSpotLight,
  createLightingVolumes,
  createVolumetricFogVolume,
  groundReflect,
  makeVariationTexture,
  createLayeredSurfaceMaterial,
  createEmissiveMaterial,
  createSpills,
  SPILLS,
} from '../../src/index.js';
import { makeProceduralPBR, makeWeatheredBox } from '../textures.js';

export const NEON_ALLEY_META = {
  id: 'neon-alley',
  name: 'Neon Rain Alley',
  tagline: 'Midnight neon pools · wet street mirror · slatted spotlight · bloom & night LUT',
  defaultHour: 0.4,
  defaultWeather: 'clear',
  cameras: {
    vista: { label: 'Alley Vista', pos: [0.4, 1.8, 12.5], target: [0, 2.2, -8.0] },
    puddle: { label: 'Puddle Glow', pos: [-1.4, 0.85, 6.2], target: [0.6, 1.6, -4.5] },
    overhead: { label: 'Starfield', pos: [0.0, 1.5, 9.0], target: [0, 9.5, -12.0] },
    closeup: { label: 'Storefront', pos: [2.4, 2.1, -1.2], target: [-4.0, 2.2, -3.5] },
  },
};

export function buildNeonAlleyScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights = [] }) {
  const hemi = new THREE.HemisphereLight('#3b2c4e', '#1a1216', 0.45);
  scene.add(hemi);

  const pools = createLampPools(scene, { dynamic: Math.max(4, (quality.lampLights && quality.lampLights.dynamic) || 6), baked: 0 });
  const areaLeft = createAreaLight(scene, {
    colour: '#ff2e93', intensity: 14, width: 3.6, height: 1.4,
    position: [-3.95, 2.8, -1.5], lookAt: [2, 1.2, -1.5], panel: true, panelGlow: 4.5,
  });
  const areaRight = createAreaLight(scene, {
    colour: '#1be7ff', intensity: 14, width: 3.2, height: 1.2,
    position: [3.95, 2.6, -6.5], lookAt: [-2, 1.2, -6.5], panel: true, panelGlow: 4.5,
  });

  const spotPool = createSpotLightPool(scene, { count: 1, shadowCount: 1, shadowMapSize: 1024 });
  const slatsCookie = makeSpotCookieTexture({ kind: 'slats', size: 256 });
  const spotTarget = new THREE.Vector3(0, 0.2, 2.0);
  let spotEnabled = true;
  const spotCtrl = createSpotLightController({
    pool: spotPool,
    sources: [{
      at: new THREE.Vector3(-2.8, 6.2, 4.5),
      target: spotTarget,
      colour: new THREE.Color('#ffaa58'),
      strength: 55,
      reach: 24,
      angle: Math.PI / 4.8,
      penumbra: 0.4,
      map: slatsCookie,
      gain: () => (spotEnabled ? 1 : 0),
    }],
    context: ctx,
  });

  // Photometric IES architectural sconces sharing ONE IES profile texture to stay well under WebGPU's 16-sampler limit
  const sconceProfile = makeProceduralIESTexture('sconce');
  const iesLeft = createIESSpotLight(scene, {
    colour: '#ffbd68',
    intensity: 54,
    distance: 14,
    angle: Math.PI / 2.5,
    position: [-3.85, 4.1, 0.8],
    target: [-3.95, 0.0, 0.8],
    iesMap: sconceProfile,
  });
  const iesRight = createIESSpotLight(scene, {
    colour: '#66dcff',
    intensity: 54,
    distance: 14,
    angle: Math.PI / 2.5,
    position: [3.85, 4.1, -3.8],
    target: [3.95, 0.0, -3.8],
    iesMap: sconceProfile,
  });

  const dynamicLights = lights([sky.sun, hemi, areaLeft.light, areaRight.light, iesLeft.light, iesRight.light, ...spotPool, ...pools.dynamic, ...extraLights]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun, ...extraLights]) };

  const variation = makeVariationTexture(256);
  const metalPanel = makeProceduralPBR({ baseHex: '#464d57', mortarHex: '#1f2329', rough: 0.48, metal: 0.35, scale: 6, pattern: 'corrugated' });
  const concrete = makeProceduralPBR({ baseHex: '#4e4c52', mortarHex: '#28262b', rough: 0.78, scale: 6, pattern: 'grid' });
  const asphalt = makeProceduralPBR({ baseHex: '#2f3036', mortarHex: '#16171c', rough: 0.82, scale: 12, pattern: 'rock' });

  // Single-layer PBR on walls (4 samplers instead of 7) so combined LTC + IES + Spot cookie + CSM stays safely under WebGPU's 16-sampler limit
  const wallMat = createLayeredSurfaceMaterial({
    name: 'alley-wall',
    layerA: { ...metalPanel, tile: 2.2 },
    variation,
    quality,
    env,
    lightSets,
    config: { grime: [0.22, 0.14, 0.1], grimeAmount: 0.48, dust: [0.32, 0.36, 0.44], dustAmount: 0.16 },
    context: ctx,
  });
  const concreteMat = createLayeredSurfaceMaterial({
    name: 'alley-concrete',
    layerA: { ...concrete, tile: 2.6 },
    variation,
    quality,
    env,
    lightSets,
    config: { grime: [0.18, 0.15, 0.14], grimeAmount: 0.45, dust: [0.3, 0.33, 0.38], dustAmount: 0.14 },
    context: ctx,
  });

  const stillMeshes = [];
  const addWall = (w, h, d, x, y, z, mat = wallMat) => {
    const m = new THREE.Mesh(makeWeatheredBox(w, h, d, 1.5), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    stillMeshes.push(m);
    return m;
  };

  // Narrow canyon-like alley walls + overhead skybridges + bollards/crates
  addWall(2.0, 9.5, 28, -5.2, 4.75, -2, wallMat);
  addWall(2.0, 10.5, 28, 5.2, 5.25, -2, concreteMat);
  addWall(10.5, 7.5, 1.8, 0, 3.75, -15.5, concreteMat);
  // Overhead industrial bridges framing the night sky
  addWall(8.6, 0.7, 2.2, 0, 6.2, -3.5, wallMat);
  addWall(8.6, 0.6, 1.8, 0, 7.6, -10.5, wallMat);
  // Alley ribs/buttresses & street crates
  for (let z = -12; z <= 8; z += 5) {
    addWall(0.55, 8.5, 0.55, -4.0, 4.25, z, concreteMat);
    addWall(0.55, 8.5, 0.55, 4.0, 4.25, z, concreteMat);
  }
  addWall(1.3, 1.1, 1.3, -3.2, 0.55, 3.2, wallMat);
  addWall(0.9, 0.75, 1.4, 3.3, 0.375, -0.5, concreteMat);
  addWall(1.4, 1.2, 1.0, 3.1, 0.6, -9.2, wallMat);

  // Hot-core neon signage & tubes down both walls
  const neonMagenta = createEmissiveMaterial({ name: 'alley-magenta', colour: '#ff2a85', glow: 8.5, context: ctx });
  const neonCyan = createEmissiveMaterial({ name: 'alley-cyan', colour: '#16e8ff', glow: 8.0, context: ctx });
  const neonAmber = createEmissiveMaterial({ name: 'alley-amber', colour: '#ff9b30', glow: 7.5, context: ctx });
  const neonViolet = createEmissiveMaterial({ name: 'alley-violet', colour: '#9b4dff', glow: 7.5, context: ctx });

  const glowingMeshes = [];
  const addTube = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    scene.add(m);
    glowingMeshes.push(m);
  };
  // Left wall vertical & horizontal signs
  addTube(0.14, 3.6, 0.14, -3.95, 3.4, 4.5, neonCyan);
  addTube(0.14, 0.16, 4.2, -3.95, 5.2, -1.5, neonMagenta);
  addTube(0.14, 3.2, 0.14, -3.95, 3.0, -7.8, neonAmber);
  // Right wall signs
  addTube(0.14, 3.4, 0.14, 3.95, 3.3, 2.2, neonMagenta);
  addTube(0.14, 0.16, 3.8, 3.95, 4.6, -6.5, neonCyan);
  addTube(0.14, 3.0, 0.14, 3.95, 2.8, -11.5, neonViolet);
  // Overhead bridge neon stripes & back focal arch
  addTube(6.8, 0.14, 0.14, 0, 5.75, -2.35, neonAmber);
  addTube(5.4, 0.18, 0.18, 0, 4.5, -14.4, neonCyan);
  addTube(0.18, 3.8, 0.18, -2.7, 2.6, -14.4, neonMagenta);
  addTube(0.18, 3.8, 0.18, 2.7, 2.6, -14.4, neonMagenta);

  // Extensive connected puddles running the length of the alley for dramatic reflections
  const spills = createSpills([
    { id: 'alley-p1', at: [-0.4, 0, 5.0], scale: 3.1, rot: 0.2 },
    { id: 'alley-p2', at: [0.6, 0, 0.4], scale: 3.4, rot: 1.4 },
    { id: 'alley-p3', at: [-0.5, 0, -4.8], scale: 3.2, rot: 2.3 },
    { id: 'alley-p4', at: [0.3, 0, -9.8], scale: 3.0, rot: 0.8 },
  ]);

  const groundMat = new THREE.MeshStandardNodeMaterial({ name: 'alley-street' });
  const gUV = positionWorld.xz.div(2.8);
  const gAlb = texture(asphalt.albedo, gUV).bias(ctx.mip.bias);
  const gNrm = texture(asphalt.normal, gUV).bias(ctx.mip.bias);
  const gOrm = texture(asphalt.ormh, gUV).bias(ctx.mip.bias);
  const sp = spills.field(positionWorld.xz, gOrm.a);
  const facing = normalize(cameraPosition.sub(positionWorld)).y.clamp(0, 1);
  const stained = mix(gAlb.rgb, gAlb.rgb.mul(vec3(0.32, 0.32, 0.36)), sp.stain.max(ctx.surface.wet.mul(0.55)));
  groundMat.colorNode = vec4(mix(stained, vec3(0.015, 0.016, 0.02), sp.pool).add(spills.film(sp.thin, facing)), 1);
  groundMat.roughnessNode = mix(mix(gOrm.g, float(0.24), sp.stain.max(ctx.surface.wet.mul(0.75))), float(0.08), sp.pool);
  groundMat.metalnessNode = float(0);
  const ripple = spills.ripples(positionWorld.xz, sp.pool.mul(ctx.surface.rain));
  const poolNormal = vec3(float(0.5).add(ripple.x), float(0.5).add(ripple.y), float(1));
  groundMat.normalNode = normalMap(mix(gNrm.rgb, poolNormal, sp.pool.mul(0.96)));
  groundMat.lightsNode = dynamicLights;
  groundMat.envMap = env;
  groundMat.userData.reflect = groundReflect({ pool: sp.pool, wet: float(0.28), relief: gNrm, context: ctx });
  groundMat.userData.trace = { fromAbove: { span: 36, size: 1024, centre: [0, -2] }, roughness: 0.35, metalness: 0 };

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(140, 140).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  scene.add(ground);

  // Hovering chrome drone patrolling down the alley
  const drone = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.45, 2),
    new THREE.MeshStandardNodeMaterial({ color: '#dde5ee', roughness: 0.12, metalness: 0.95, envMap: env, lightsNode: dynamicLights }),
  );
  drone.name = 'alley-drone';
  drone.position.set(0, 1.5, 1.5);
  drone.castShadow = true;
  scene.add(drone);

  const alleySources = [
    { at: new THREE.Vector3(-3.0, 3.2, 4.5), colour: new THREE.Color('#16e8ff'), strength: 18, reach: 13 },
    { at: new THREE.Vector3(3.0, 3.2, 2.2), colour: new THREE.Color('#ff2a85'), strength: 18, reach: 13 },
    { at: new THREE.Vector3(-2.8, 3.6, -1.5), colour: new THREE.Color('#ff2a85'), strength: 20, reach: 14 },
    { at: new THREE.Vector3(2.8, 3.4, -6.5), colour: new THREE.Color('#16e8ff'), strength: 20, reach: 14 },
    { at: new THREE.Vector3(-2.8, 3.0, -7.8), colour: new THREE.Color('#ff9b30'), strength: 16, reach: 12 },
    { at: new THREE.Vector3(2.8, 2.8, -11.5), colour: new THREE.Color('#9b4dff'), strength: 16, reach: 12 },
    { at: new THREE.Vector3(0, 4.2, -13.2), colour: new THREE.Color('#16e8ff'), strength: 18, reach: 14 },
  ];
  const lamps = createLampPoolController({
    pools,
    sources: { dynamic: alleySources },
    context: ctx,
  });

  const volumes = createLightingVolumes({
    zones: [{ id: 'neon-corridor', box: [-4.5, 0, -14, 4.5, 6, 8], fade: 3.0, exposure: 1.08, fogDensityScale: 1.25 }],
  });

  const alleyFog = createVolumetricFogVolume({
    size: [10, 7.5, 24],
    position: [0, 3.4, -2.5],
    colour: '#8ca8d8',
    config: { steps: 24, density: 0.1, scattering: 1.2, noiseScale: 0.16, noiseSpeed: 0.1, heightFade: 0.4 },
    lightsNode: lights([...spotPool, ...pools.dynamic, ...extraLights]),
  });
  if (volumetricScene) volumetricScene.add(alleyFog.mesh);

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, ground],
    glowingMeshes: [...glowingMeshes, ...(areaLeft.panel ? [areaLeft.panel] : []), ...(areaRight.panel ? [areaRight.panel] : [])],
    mirrorMoving: [sky.dome, drone],
    mirrorLamps: pools.dynamic,
    mirrorSpots: spills.spots(),
    mirrorPlane: 0,
    volumetricVolumes: [alleyFog],
    volumes,
    onAreaLightToggle: (on) => {
      areaLeft.setIntensity(on ? 14 : 0); if (areaLeft.panel) areaLeft.panel.visible = on;
      areaRight.setIntensity(on ? 14 : 0); if (areaRight.panel) areaRight.panel.visible = on;
    },
    onSpotLightToggle: (on) => { spotEnabled = on; iesLeft.setIntensity(on ? 54 : 0); iesRight.setIntensity(on ? 54 : 0); },
    update(t, dt, camera, contactGroup) {
      const dz = Math.sin(t * 0.45) * 6.5 - 2.0;
      const dx = Math.cos(t * 0.9) * 1.1;
      const dy = 1.65 + Math.sin(t * 2.1) * 0.2;
      drone.position.set(dx, dy, dz);
      drone.rotation.y = t * 1.1;
      spotTarget.set(Math.sin(t * 0.5) * 2.2, 0.2, 1.5 + Math.cos(t * 0.4) * 3.0);
      // Subtle electrical hum/flicker on one cyan alley neon
      const pulse = Math.sin(t * 23) * Math.sin(t * 7.1);
      alleySources[0].strength = pulse > 0.86 ? 4 : 18;
      contactGroup.begin();
      contactGroup.add(dx, 0, dz, 0.7, dy - 0.45);
      lamps.update(camera, dt);
      spotCtrl.update(camera, dt, 1);
    },
  };
}
