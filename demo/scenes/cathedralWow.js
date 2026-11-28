// Scene 2: Sunlit Cathedral of Light ("WOW" Cinematic Storytelling Lighting — inspired by 80.lv's "Working on Lighting for Video Games")
// Highlights: monumental vaulted stone nave with high clerestory windows slicing dramatic chiaroscuro
// golden sunbeams through a 3D volumetric nave fog volume onto a gleaming dark reflecting stone floor;
// alternating bars of blazing light and deep cool shadow; focal SSS alabaster & gold relic altar bathed
// in the hero shaft; cool sky-blue LTC aisle bounce; warm sanctuary embers; and a lone swaying sacred
// tree growing through the collapsed apse oculus.
import * as THREE from 'three/webgpu';
import { lights, positionWorld, normalMap, vec4, float, texture } from 'three/tsl';
import {
  createLampPools,
  createLampPoolController,
  createAreaLight,
  createSpotLightPool,
  createSpotLightController,
  createProjectorLight,
  createLightingVolumes,
  createVolumetricFogVolume,
  groundReflect,
  makeVariationTexture,
  createLayeredSurfaceMaterial,
  createEmissiveMaterial,
  createSubsurfaceMaterial,
  createGlassMaterial,
} from '../../src/index.js';
import { makeProceduralPBR, makeWeatheredBox } from '../textures.js';
import { createProceduralTree } from '../tree.js';

export const CATHEDRAL_META = {
  id: 'cathedral',
  name: 'Cathedral of Light',
  tagline: 'Chiaroscuro sun shafts · vaulted volumetric nave · SSS golden altar · broken oculus tree',
  defaultHour: 15.8,
  defaultWeather: 'haze',
  defaultFogScale: 1.35,
  cameras: {
    nave: { label: 'Grand Nave', pos: [0.0, 2.3, 13.8], target: [0.0, 2.9, -10.0] },
    sunbeams: { label: 'Light Shafts', pos: [-5.8, 2.1, 8.5], target: [2.2, 2.5, -5.5] },
    altar: { label: 'Relic Altar', pos: [3.2, 1.9, -2.5], target: [0.0, 2.0, -9.8] },
    oculus: { label: 'Broken Oculus', pos: [-2.4, 1.7, -5.2], target: [0.5, 5.2, -13.5] },
  },
};

export function buildCathedralScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights = [] }) {
  // Subtle cool-blue vaulted shadow fill so dark stonework retains depth without washing out chiaroscuro
  const hemi = new THREE.HemisphereLight('#6b88b8', '#2a221d', 0.42);
  scene.add(hemi);

  const pools = createLampPools(scene, { dynamic: Math.max(4, (quality.lampLights && quality.lampLights.dynamic) || 4), baked: 0 });
  // Soft cool skylight bounce in the shaded east aisle (classic warm-key / cool-fill contrast)
  const aisleFill = createAreaLight(scene, {
    colour: '#78a8e8', intensity: 7, width: 10, height: 3.5,
    position: [7.6, 4.2, -1.5], lookAt: [-2, 1.5, -1.5], panel: false,
  });

  // Two high clerestory hero spotlights simulating intense directional sun shafts piercing the nave windows
  const spotPool = createSpotLightPool(scene, { count: 2, shadowCount: 2, shadowMapSize: 1024 });
  let spotEnabled = true;
  const spotCtrl = createSpotLightController({
    pool: spotPool,
    sources: [
      {
        at: new THREE.Vector3(-9.2, 9.8, 1.8),
        target: new THREE.Vector3(1.4, 0.2, -0.5),
        colour: new THREE.Color('#ffcf92'),
        strength: 165,
        reach: 34,
        angle: Math.PI / 6.2,
        penumbra: 0.48,
        gain: () => (spotEnabled ? 1 : 0),
      },
      {
        at: new THREE.Vector3(-8.8, 10.2, -6.5),
        target: new THREE.Vector3(0.0, 1.6, -9.8),
        colour: new THREE.Color('#ffd8a2'),
        strength: 195,
        reach: 34,
        angle: Math.PI / 6.5,
        penumbra: 0.45,
        gain: () => (spotEnabled ? 1 : 0),
      },
    ],
    context: ctx,
  });

  // Stained-glass Gothic rose-window ProjectorLight casting jewel-toned color onto the sanctuary floor
  const roseProjector = createProjectorLight(scene, {
    colour: '#ffffff',
    intensity: 155,
    distance: 30,
    angle: Math.PI / 5.4,
    penumbra: 0.2,
    position: [-7.9, 8.6, -2.5],
    target: [1.5, 0.0, -4.5],
    pattern: 'stained-glass',
    castShadow: false,
  });

  const dynamicLights = lights([sky.sun, hemi, aisleFill.light, roseProjector.light, ...spotPool, ...pools.dynamic, ...extraLights]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun, ...extraLights]) };

  // 3D raymarched volumetric nave fog catching the blazing clerestory sunbeams & stained glass!
  const naveFog = createVolumetricFogVolume({
    size: [18, 11, 28],
    position: [0, 5.2, -1.5],
    colour: '#f5d8b8',
    config: { steps: 30, density: 0.13, scattering: 1.45, noiseScale: 0.11, noiseSpeed: 0.05, heightFade: 0.25 },
    lightsNode: lights([sky.sun, roseProjector.light, ...spotPool, ...pools.dynamic, ...extraLights]),
  });
  if (volumetricScene) volumetricScene.add(naveFog.mesh);

  const variation = makeVariationTexture(256);
  const limestone = makeProceduralPBR({ baseHex: '#9d9284', mortarHex: '#524b43', rough: 0.82, scale: 5, pattern: 'brick' });
  const marbleFloor = makeProceduralPBR({ baseHex: '#2c2f36', mortarHex: '#181a1f', rough: 0.24, scale: 6, pattern: 'grid' });

  // Single-layer limestone keeps sampler count safely under WebGPU's 16-sampler limit alongside LTC + ProjectorLight + 2 shadowed spots + CSM
  const stoneMat = createLayeredSurfaceMaterial({
    name: 'cathedral-limestone',
    layerA: { ...limestone, tile: 3.2 },
    variation,
    quality,
    env,
    lightSets,
    config: { grime: [0.22, 0.2, 0.18], grimeAmount: 0.42, dust: [0.58, 0.52, 0.44], dustAmount: 0.22 },
    context: ctx,
  });

  const goldMat = new THREE.MeshStandardNodeMaterial({
    name: 'cathedral-gold',
    color: '#d9a44a',
    roughness: 0.2,
    metalness: 0.94,
    envMap: env,
    lightsNode: dynamicLights,
  });

  const stillMeshes = [];
  const addBlock = (w, h, d, x, y, z, mat = stoneMat) => {
    const m = new THREE.Mesh(makeWeatheredBox(w, h, d, 1.5), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    stillMeshes.push(m);
    return m;
  };

  // Tall nave colonnade columns on both sides
  const colZ = [8.5, 3.5, -1.5, -6.5, -11.5];
  for (const z of colZ) {
    // Left (west) monumental column + base plinth + capital
    addBlock(1.4, 0.7, 1.4, -5.2, 0.35, z);
    const colL = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.52, 8.6, 16), stoneMat);
    colL.position.set(-5.2, 5.0, z);
    colL.castShadow = colL.receiveShadow = true;
    scene.add(colL);
    stillMeshes.push(colL);

    // Right (east) monumental column
    addBlock(1.4, 0.7, 1.4, 5.2, 0.35, z);
    const colR = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.52, 8.6, 16), stoneMat);
    colR.position.set(5.2, 5.0, z);
    colR.castShadow = colR.receiveShadow = true;
    scene.add(colR);
    stillMeshes.push(colR);

    // Transverse vault beam spanning the nave (leaving collapsed gaps near the apse for sun!)
    if (z > -8) addBlock(11.6, 0.95, 1.0, 0, 9.6, z);
  }

  // West wall with tall pierced clerestory window embrasures (letting sunbeams slice across the nave)
  addBlock(1.2, 3.6, 26, -8.4, 1.8, -1.5); // lower nave wall
  addBlock(1.2, 2.0, 26, -8.4, 9.8, -1.5); // upper clerestory lintel
  for (const z of [10.0, 5.8, 1.2, -3.4, -8.0, -12.8]) {
    addBlock(1.4, 5.6, 2.0, -8.4, 6.2, z); // tall stone mullions between window openings
  }

  // Solid shadowed east aisle wall + roof slab (carving strong light-vs-shadow contrast)
  addBlock(1.2, 10.8, 26, 8.4, 5.4, -1.5);
  addBlock(18.0, 0.9, 17.5, 0, 10.8, 2.2); // solid roof over front/mid nave; collapsed open over apse!

  // Stepped sanctuary dais & focal altar in the hero sunbeam pool
  addBlock(7.6, 0.36, 5.8, 0, 0.18, -9.8);
  addBlock(5.2, 0.36, 3.8, 0, 0.54, -9.8);
  addBlock(2.2, 0.95, 1.3, 0, 1.18, -9.8);

  // Focal Hero Relic: glowing subsurface-scattering alabaster sculpture framed by a golden halo ring
  const relicMat = createSubsurfaceMaterial({
    name: 'cathedral-relic-sss',
    env,
    lightSets,
    config: { colour: '#f7eadc', scatterColor: '#ff7d3a', roughness: 0.28, scale: 1.25 },
    context: ctx,
  });
  const relic = new THREE.Mesh(new THREE.TorusKnotGeometry(0.55, 0.17, 112, 24), relicMat);
  relic.position.set(0, 2.45, -9.8);
  relic.castShadow = relic.receiveShadow = true;
  scene.add(relic);

  const halo = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.055, 16, 64), goldMat);
  halo.position.set(0, 2.55, -10.35);
  halo.castShadow = true;
  scene.add(halo);

  // Tall stained-glass-inspired optical crystal spire behind the altar
  const crystal = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.42, 0),
    createGlassMaterial({ name: 'cathedral-crystal', colour: '#fff4df', attenuationColor: '#ffba66', ior: 1.65, dispersion: 0.35, env, lightSets }),
  );
  crystal.position.set(0, 4.15, -9.8);
  crystal.scale.set(0.8, 1.8, 0.8);
  scene.add(crystal);

  // Warm sanctuary braziers flanking the altar steps (subtle warm storytelling accent)
  const flameMat = createEmissiveMaterial({ name: 'cathedral-flame', colour: '#ff9638', glow: 7.5, context: ctx });
  const glowingMeshes = [];
  const lampSources = [];
  for (const [bx, bz] of [[-2.9, -7.8], [2.9, -7.8], [-4.2, 1.0], [4.2, 1.0]]) {
    addBlock(0.65, 1.1, 0.65, bx, 0.55, bz);
    const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 10), flameMat);
    bowl.position.set(bx, 1.22, bz);
    scene.add(bowl);
    glowingMeshes.push(bowl);
    lampSources.push({ at: new THREE.Vector3(bx, 1.5, bz), colour: new THREE.Color('#ff9a40'), strength: 13, reach: 12 });
  }

  // Lone sacred wind-swaying tree growing through the sunlit ruined apse behind the altar
  const tree = createProceduralTree({
    scene,
    position: [0.4, 0, -15.6],
    scale: 1.35,
    rotationY: 0.3,
    leafRGB: [88, 134, 58],
    highlightRGB: [168, 186, 76],
    sunDir: sky.sunDir,
    env,
    lightSets,
    wind: quality.wind,
    seed: 91,
    ctx,
  });

  // Gleaming dark marble nave floor catching crisp reflections of the golden sunbeams, altar & colonnades
  const floorMat = new THREE.MeshStandardNodeMaterial({ name: 'cathedral-floor' });
  const fUV = positionWorld.xz.div(3.4);
  const fAlb = texture(marbleFloor.albedo, fUV).bias(ctx.mip.bias);
  const fNrm = texture(marbleFloor.normal, fUV).bias(ctx.mip.bias);
  const fOrm = texture(marbleFloor.ormh, fUV).bias(ctx.mip.bias);
  floorMat.colorNode = vec4(fAlb.rgb, 1);
  floorMat.roughnessNode = fOrm.g.mul(0.5);
  floorMat.metalnessNode = float(0.18);
  floorMat.normalNode = normalMap(fNrm.rgb);
  floorMat.lightsNode = dynamicLights;
  floorMat.envMap = env;
  floorMat.userData.reflect = groundReflect({ pool: float(0.62), wet: float(0.28), relief: fNrm, context: ctx });
  floorMat.userData.trace = { map: marbleFloor.albedo, normalMap: marbleFloor.normal, roughness: 0.2, metalness: 0.18 };

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(180, 180).rotateX(-Math.PI / 2), floorMat);
  floor.receiveShadow = true;
  scene.add(floor);

  const lamps = createLampPoolController({ pools, sources: { dynamic: lampSources }, context: ctx });
  const volumes = createLightingVolumes({
    zones: [{ id: 'cathedral-nave', box: [-8.5, 0, -13, 8.5, 10.5, 11], fade: 3.5, exposure: 1.12, fogDensityScale: 0.65 }],
  });

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, floor, tree.trunkMesh],
    glowingMeshes,
    mirrorMoving: [sky.dome, relic, halo, crystal, tree.group],
    mirrorLamps: pools.dynamic,
    mirrorSpots: [{ at: [0, -3.5], radius: 13 }],
    mirrorPlane: 0,
    volumetricVolumes: [naveFog],
    volumes,
    onAreaLightToggle: (on) => { aisleFill.setIntensity(on ? 7 : 0); },
    onSpotLightToggle: (on) => { spotEnabled = on; roseProjector.setIntensity(on ? 155 : 0); },
    update(t, dt, camera, contactGroup) {
      relic.rotation.y = t * 0.3;
      crystal.position.y = 4.15 + Math.sin(t * 1.4) * 0.12;
      crystal.rotation.y = -t * 0.5;
      // Subtle sanctuary brazier fire flicker
      for (let i = 0; i < lampSources.length; i++) {
        const ph = i * 1.87;
        lampSources[i].strength = 13 * (0.87 + 0.13 * Math.sin(t * 6.8 + ph) + 0.07 * Math.sin(t * 14.3 + ph * 2.1));
      }
      contactGroup.begin();
      contactGroup.add(0.4, 0, -15.6, 2.0, 0, 0.55);
      lamps.update(camera, dt);
      spotCtrl.update(camera, dt, 1);
    },
  };
}
