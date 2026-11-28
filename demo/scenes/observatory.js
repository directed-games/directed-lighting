// Scene 5: Cosmic Observatory — Procedural Celestial Sky, Sagittarius A* Black Hole Lensing, Milky Way & Mirror Deck
// Highlights: unobstructed 360° horizon framing the turning 6-layer anti-aliased Milky Way, dust lanes,
// pink star-forming nebulae, twin moons, and Sagittarius A* with gravitational lensing & spiral vortex;
// elevated brass & obsidian mirror platform reflecting the entire night sky + glowing cyan orrery.
import * as THREE from 'three/webgpu';
import { lights, positionWorld, normalMap, vec4, float, texture } from 'three/tsl';
import {
  createLampPools,
  createLampPoolController,
  createLightingVolumes,
  groundReflect,
  makeVariationTexture,
  createLayeredSurfaceMaterial,
  createEmissiveMaterial,
  createGlassMaterial,
} from '../../src/index.js';
import { makeProceduralPBR } from '../textures.js';

export const OBSERVATORY_META = {
  id: 'observatory',
  name: 'Cosmic Observatory',
  tagline: 'Sagittarius A* gravitational lensing · 6-layer Milky Way · twin moons · sky mirror deck',
  defaultHour: 0.15,
  defaultWeather: 'clear',
  cameras: {
    horizon: { label: 'Event Horizon', pos: [0.0, 2.2, 13.8], target: [-1.4, 7.2, -16.0] },
    mirror: { label: 'Sky Mirror', pos: [5.5, 1.35, 8.8], target: [-0.8, 2.8, -6.0] },
    moons: { label: 'Twin Moons', pos: [-9.5, 2.4, 7.5], target: [12.0, 6.0, -8.0] },
    dawn: { label: 'Dawn Horizon', pos: [11.0, 3.2, 11.0], target: [0.0, 2.6, 0.0], hour: 6.1 },
  },
};

export function buildObservatoryScene({ scene, sky, env, quality, ctx }) {
  const hemi = new THREE.HemisphereLight('#3c2c38', '#140f10', 0.45);
  scene.add(hemi);

  const pools = createLampPools(scene, { dynamic: Math.max(4, (quality.lampLights && quality.lampLights.dynamic) || 4), baked: 0 });
  const dynamicLights = lights([sky.sun, hemi, ...pools.dynamic]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun]) };

  const variation = makeVariationTexture(256);
  const obsidian = makeProceduralPBR({ baseHex: '#1f222a', mortarHex: '#0d0f14', rough: 0.18, metal: 0.25, scale: 4, pattern: 'grid' });
  const stoneRim = makeProceduralPBR({ baseHex: '#5a5049', mortarHex: '#2e2824', rough: 0.72, scale: 6, pattern: 'brick' });

  const rimMat = createLayeredSurfaceMaterial({
    name: 'observatory-stone',
    layerA: { ...stoneRim, tile: 2.5 },
    variation,
    quality,
    env,
    lightSets,
    config: { dustAmount: 0.15, grimeAmount: 0.15 },
    context: ctx,
  });
  const brassMat = new THREE.MeshStandardNodeMaterial({
    name: 'observatory-brass',
    color: '#c9974c',
    roughness: 0.24,
    metalness: 0.92,
    envMap: env,
    lightsNode: dynamicLights,
  });

  const stillMeshes = [];
  const addStill = (mesh) => {
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    stillMeshes.push(mesh);
    return mesh;
  };

  // Outer stepped stone observatory amphitheatre ring
  const outerRing = addStill(new THREE.Mesh(new THREE.TorusGeometry(9.2, 0.65, 16, 64).rotateX(Math.PI / 2), rimMat));
  outerRing.position.y = 0.25;

  // Eight low stone obelisk pylons framing the horizon with warm marker beacons
  const warmBeacon = createEmissiveMaterial({ name: 'obs-beacon', colour: '#ffae63', glow: 6.0, context: ctx });
  const cyanOrrery = createEmissiveMaterial({ name: 'obs-orrery', colour: '#2ae8ff', glow: 7.5, context: ctx });
  const glowingMeshes = [];
  const lampSources = [];

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(a) * 9.2, z = Math.sin(a) * 9.2;
    const pylon = addStill(new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.9, 0.65), rimMat));
    pylon.position.set(x, 0.95, z);
    pylon.rotation.y = -a;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.28), warmBeacon);
    cap.position.set(x, 2.04, z);
    scene.add(cap);
    glowingMeshes.push(cap);
    if (i % 2 === 0) {
      lampSources.push({ at: new THREE.Vector3(x * 0.88, 2.1, z * 0.88), colour: new THREE.Color('#ffaa5a'), strength: 10, reach: 12 });
    }
  }

  // Central armillary / brass astronomical rings framing the sky
  const outerArmillary = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.08, 16, 64), brassMat);
  outerArmillary.position.set(0, 3.6, 0);
  outerArmillary.rotation.x = 0.45;
  outerArmillary.castShadow = true;
  scene.add(outerArmillary);

  const innerArmillary = new THREE.Mesh(new THREE.TorusGeometry(2.3, 0.06, 16, 64), brassMat);
  innerArmillary.position.set(0, 3.6, 0);
  innerArmillary.rotation.y = 0.7;
  innerArmillary.castShadow = true;
  scene.add(innerArmillary);

  const orreryHalo = new THREE.Mesh(new THREE.TorusGeometry(1.4, 0.035, 12, 64), cyanOrrery);
  orreryHalo.position.set(0, 3.6, 0);
  scene.add(orreryHalo);
  glowingMeshes.push(orreryHalo);

  const coreLens = new THREE.Mesh(
    new THREE.SphereGeometry(0.62, 32, 24),
    createGlassMaterial({ name: 'obs-lens', colour: '#dff7ff', attenuationColor: '#48c8ff', ior: 1.62, dispersion: 0.4, env, lightSets }),
  );
  coreLens.position.set(0, 3.6, 0);
  scene.add(coreLens);
  lampSources.push({ at: new THREE.Vector3(0, 3.6, 0), colour: new THREE.Color('#2ae8ff'), strength: 16, reach: 16 });

  // Central mirror-polished obsidian deck reflecting the full Milky Way & Sagittarius A*
  const deckMat = new THREE.MeshStandardNodeMaterial({ name: 'observatory-mirror-deck' });
  const dUV = positionWorld.xz.div(3.5);
  const dAlb = texture(obsidian.albedo, dUV).bias(ctx.mip.bias);
  const dNrm = texture(obsidian.normal, dUV).bias(ctx.mip.bias);
  deckMat.colorNode = vec4(dAlb.rgb.mul(0.45), 1);
  deckMat.roughnessNode = float(0.06);
  deckMat.metalnessNode = float(0.2);
  deckMat.normalNode = normalMap(dNrm.rgb);
  deckMat.lightsNode = dynamicLights;
  deckMat.envMap = env;
  deckMat.userData.reflect = groundReflect({ pool: float(0.95), wet: float(0.2), relief: dNrm, context: ctx });
  deckMat.userData.trace = { color: new THREE.Color('#12141a'), roughness: 0.06, metalness: 0.25 };

  const deck = new THREE.Mesh(new THREE.CircleGeometry(9.1, 64).rotateX(-Math.PI / 2), deckMat);
  deck.position.y = 0.02;
  deck.receiveShadow = true;
  scene.add(deck);

  // Surrounding desert plain
  const desertMat = new THREE.MeshStandardNodeMaterial({ color: '#3b312a', roughness: 0.95, metalness: 0, lightsNode: dynamicLights, envMap: env });
  const desert = new THREE.Mesh(new THREE.PlaneGeometry(300, 300).rotateX(-Math.PI / 2), desertMat);
  desert.receiveShadow = true;
  scene.add(desert);

  const lamps = createLampPoolController({ pools, sources: { dynamic: lampSources }, context: ctx });
  const volumes = createLightingVolumes({ zones: [] });

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, deck, desert],
    glowingMeshes,
    mirrorMoving: [sky.dome, outerArmillary, innerArmillary, orreryHalo, coreLens],
    mirrorLamps: pools.dynamic,
    mirrorSpots: [{ at: [0, 0], radius: 9.5 }],
    mirrorPlane: 0.02,
    volumes,
    update(t, dt, camera, contactGroup) {
      outerArmillary.rotation.y = t * 0.22;
      innerArmillary.rotation.x = t * 0.35;
      innerArmillary.rotation.z = t * 0.18;
      orreryHalo.rotation.x = Math.PI / 2 + Math.sin(t * 0.5) * 0.45;
      orreryHalo.rotation.y = t * 0.4;
      contactGroup.begin();
      contactGroup.add(0, 0.02, 0, 1.4, 2.2, 0.5);
      lamps.update(camera, dt);
    },
  };
}
