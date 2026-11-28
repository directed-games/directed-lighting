// Scene 5: Grass Field & GLB Lookdev Stage
// Highlights: rolling sunlit meadow with 8,500 GPU-instanced wind-swaying grass blades responding live
// to both wind strength AND wind direction (0°–360°), dusk/night glowing GPU fireflies, swaying hero
// tree, gentle meadow mist, stone lookdev plinth, toggleable 3-Point LTC Studio Rim Rig, turntable
// spin & scale/height controls, and drag-and-drop local `.glb`/`.gltf` + `.hdr`/`.exr` inspection!
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  lights, positionLocal, positionWorld, normalWorld, uv, vec3, vec4, float, mix,
  texture, normalMap, smoothstep, dot, sin, cos, time, attribute, instanceIndex,
} from 'three/tsl';
import {
  WIND,
  gustAt,
  windDirection,
  setInstanceWind,
  instanceXZ,
  toInstance,
  createAreaLight,
  createVolumetricFogVolume,
  createLayeredSurfaceMaterial,
  makeVariationTexture,
  prepareGLTF,
} from '../../src/index.js';
import { makeProceduralPBR } from '../textures.js';
import { createProceduralTree } from '../tree.js';

export const FIELD_GLB_META = {
  id: 'field-glb',
  name: 'Grass Field · GLB',
  tagline: 'Wind-swept grass & dusk fireflies · 3-point studio rig · drop any local .glb or .hdr/.exr',
  defaultHour: 15.6,
  defaultWeather: 'haze',
  defaultFogScale: 0.75,
  supportsGLB: true,
  cameras: {
    stage: { label: 'GLB Plinth', pos: [5.4, 2.4, 6.2], target: [0.0, 1.35, 0.0] },
    lowGrass: { label: 'Grass Wave', pos: [-6.5, 1.05, 5.2], target: [0.8, 1.2, -1.5] },
    meadow: { label: 'Meadow Wide', pos: [11.5, 4.6, 12.0], target: [-1.0, 1.8, -2.0] },
    duskFireflies: { label: 'Dusk Fireflies', pos: [-5.2, 1.8, 7.6], target: [0.0, 1.5, -1.5], hour: 18.8 },
  },
};

/** Builds a curved 4-segment tapered grass blade geometry (rooted at y = 0, tip at y = 1). */
function createGrassBladeGeometry() {
  const segs = 4;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const width = 0.048 * (1 - t * 0.88);
    const y = t;
    const bendZ = t * t * 0.18;
    positions.push(-width, y, bendZ, width, y, bendZ);
    uvs.push(0, t, 1, t);
    if (i < segs) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function seededRng(seed) {
  let s = seed | 0;
  return () => {
    s = (s * 1664525 + 1013904223) | 0;
    return ((s >>> 0) % 100000) / 100000;
  };
}

export function buildFieldGlbScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights = [] }) {
  const hemi = new THREE.HemisphereLight('#a8c8f0', '#3d4a28', 0.65);
  scene.add(hemi);

  // Toggleable 3-Point Studio Rim Rig (warm key, cool fill, crisp edge rim LTC softboxes)
  const studioKey = createAreaLight(scene, {
    colour: '#ffe0ba', intensity: 0, width: 3.4, height: 1.8,
    position: [-3.8, 3.2, 3.2], lookAt: [0, 1.3, 0], panel: true, panelGlow: 3.0,
  });
  const studioFill = createAreaLight(scene, {
    colour: '#96ceff', intensity: 0, width: 3.4, height: 1.8,
    position: [4.2, 2.8, 2.4], lookAt: [0, 1.3, 0], panel: true, panelGlow: 2.6,
  });
  const studioRim = createAreaLight(scene, {
    colour: '#ff9ad6', intensity: 0, width: 4.0, height: 0.9,
    position: [0.4, 3.6, -4.0], lookAt: [0, 1.3, 0], panel: true, panelGlow: 3.6,
  });
  const studioPanels = [studioKey.panel, studioFill.panel, studioRim.panel].filter(Boolean);
  studioPanels.forEach((p) => { p.visible = false; });

  const dynamicLights = lights([sky.sun, hemi, studioKey.light, studioFill.light, studioRim.light, ...extraLights]);
  const lightSets = { still: dynamicLights, dynamic: dynamicLights, far: lights([sky.sun, ...extraLights]) };

  const variation = makeVariationTexture(256);
  const meadowSoil = makeProceduralPBR({ baseHex: '#46582a', mortarHex: '#2f3d1d', rough: 0.92, scale: 8, pattern: 'rock' });
  const stonePadTex = makeProceduralPBR({ baseHex: '#8d887e', mortarHex: '#524e47', rough: 0.72, scale: 5, pattern: 'grid' });

  // Wide grassy terrain plane
  const groundMat = new THREE.MeshStandardNodeMaterial({ name: 'meadow-ground' });
  const gUV = positionWorld.xz.div(5.5);
  const gAlb = texture(meadowSoil.albedo, gUV).bias(ctx.mip.bias);
  const gNrm = texture(meadowSoil.normal, gUV).bias(ctx.mip.bias);
  const gOrm = texture(meadowSoil.ormh, gUV).bias(ctx.mip.bias);
  const macro = texture(variation, positionWorld.xz.div(26));
  const fieldTint = mix(vec3(0.78, 0.88, 0.62), vec3(1.12, 1.06, 0.78), macro.r);
  groundMat.colorNode = vec4(gAlb.rgb.mul(fieldTint).mul(float(1).sub(ctx.surface.wet.mul(0.28))), 1);
  groundMat.roughnessNode = mix(gOrm.g, float(0.26), ctx.surface.wet.mul(0.75));
  groundMat.metalnessNode = float(0);
  groundMat.normalNode = normalMap(gNrm.rgb);
  groundMat.lightsNode = dynamicLights;
  groundMat.envMap = env;
  groundMat.userData.trace = { map: meadowSoil.albedo, normalMap: meadowSoil.normal, roughness: 0.92, metalness: 0 };

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 240).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  scene.add(ground);

  const stillMeshes = [];

  // Clean stone lookdev plinth at (0, 0, 0) for inspecting loaded .glb models
  const plinthMat = createLayeredSurfaceMaterial({
    name: 'field-plinth',
    layerA: { ...stonePadTex, tile: 2.2 },
    variation,
    quality,
    env,
    lightSets,
    config: { grime: [0.22, 0.28, 0.14], grimeAmount: 0.3, dust: [0.55, 0.54, 0.48], dustAmount: 0.15 },
    context: ctx,
  });
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.85, 0.16, 48), plinthMat);
  plinth.position.set(0, 0.08, 0);
  plinth.castShadow = plinth.receiveShadow = true;
  scene.add(plinth);
  stillMeshes.push(plinth);

  const plinthTopY = 0.16;

  // Tasteful default lookdev calibration sculpture (hidden automatically when a user loads a .glb)
  const placeholderGroup = new THREE.Group();
  placeholderGroup.name = 'default-glb-placeholder';
  const ceramicMat = new THREE.MeshStandardNodeMaterial({
    name: 'plinth-ceramic',
    color: '#d9d0c3',
    roughness: 0.32,
    metalness: 0.08,
    envMap: env,
    lightsNode: dynamicLights,
  });
  const bronzeMat = new THREE.MeshStandardNodeMaterial({
    name: 'plinth-bronze',
    color: '#c98e46',
    roughness: 0.24,
    metalness: 0.88,
    envMap: env,
    lightsNode: dynamicLights,
  });
  const torus = new THREE.Mesh(new THREE.TorusKnotGeometry(0.68, 0.2, 112, 24), ceramicMat);
  torus.position.set(0, plinthTopY + 1.05, 0);
  torus.castShadow = torus.receiveShadow = true;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.12, 0.045, 16, 64), bronzeMat);
  ring.position.set(0, plinthTopY + 1.05, 0);
  ring.rotation.x = Math.PI * 0.18;
  ring.castShadow = true;
  placeholderGroup.add(torus, ring);
  scene.add(placeholderGroup);

  // Container for user-loaded local .glb / .gltf models
  const glbRoot = new THREE.Group();
  glbRoot.name = 'user-glb-root';
  scene.add(glbRoot);

  // 8,500 GPU-instanced wind-swaying grass blades surrounding the lookdev plinth
  const bladeCount = quality.wind === false ? 3000 : 8500;
  const bladeGeom = createGrassBladeGeometry();
  const rng = seededRng(2026);
  const places = [];
  const dummy = new THREE.Object3D();

  const bladeMat = new THREE.MeshStandardNodeMaterial({
    name: 'meadow-grass-blades',
    roughness: 0.62,
    metalness: 0,
    side: THREE.DoubleSide,
    envMap: env,
    lightsNode: dynamicLights,
  });

  // TSL wind bending driven by live `windDirection(ctx)` + `gustAt()` + `ctx.wind.strength`
  const h = uv().y;
  const flex = h.mul(h);
  const baseXZ = instanceXZ();
  const gust = gustAt(baseXZ, WIND, ctx);
  const flutter = sin(gust.mul(3.4).add(float(instanceIndex).mul(0.73))).mul(0.08).mul(ctx.wind.strength);
  const dir = windDirection(ctx);
  const pushWorld = vec3(
    dir.x.mul(gust.mul(0.46).add(flutter)),
    gust.mul(-0.14).mul(ctx.wind.strength),
    dir.y.mul(gust.mul(0.46).add(flutter)),
  );
  const swayLocal = toInstance(pushWorld).mul(flex).mul(ctx.surface.wind);
  bladeMat.positionNode = positionLocal.add(swayLocal);

  const rootCol = vec3(0.07, 0.14, 0.035);
  const midCol = vec3(0.18, 0.34, 0.075);
  const tipCol = vec3(0.42, 0.52, 0.14);
  const shade = mix(mix(rootCol, midCol, smoothstep(0.0, 0.55, h)), tipCol, smoothstep(0.45, 1.0, h));
  const patchVar = texture(variation, positionWorld.xz.div(18)).r;
  bladeMat.colorNode = vec4(shade.mul(mix(float(0.72), float(1.24), patchVar)), 1);
  const backlit = dot(normalWorld.negate(), ctx.sun.dir).max(0).mul(h).mul(ctx.sun.strength).mul(0.16);
  bladeMat.emissiveNode = vec3(0.32, 0.45, 0.08).mul(backlit);
  bladeMat.userData.trace = { color: '#3b6220', roughness: 0.75, metalness: 0, side: THREE.DoubleSide };

  const grassMesh = new THREE.InstancedMesh(bladeGeom, bladeMat, bladeCount);
  grassMesh.castShadow = false;
  grassMesh.receiveShadow = true;

  let placed = 0;
  while (placed < bladeCount) {
    const radius = 3.15 + Math.pow(rng(), 0.72) * 30;
    const angle = rng() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const rotY = rng() * Math.PI * 2;
    const heightScale = 0.42 + rng() * 0.62;
    const widthScale = 0.75 + rng() * 0.65;

    dummy.position.set(x, 0, z);
    dummy.rotation.set((rng() - 0.5) * 0.18, rotY, (rng() - 0.5) * 0.18);
    dummy.scale.set(widthScale, heightScale, 1);
    dummy.updateMatrix();
    grassMesh.setMatrixAt(placed, dummy.matrix);
    places.push({ at: [x, 0, z], rot: rotY });
    placed++;
  }
  grassMesh.instanceMatrix.needsUpdate = true;
  setInstanceWind(bladeGeom, places);
  scene.add(grassMesh);

  // 180 GPU-instanced dusk & night fireflies hovering gently above the grass meadow
  const fireflyCount = 180;
  const ffGeom = new THREE.SphereGeometry(0.036, 6, 5);
  const ffSeeds = new Float32Array(fireflyCount * 4);
  for (let i = 0; i < fireflyCount; i++) {
    const r = 3.6 + rng() * 19;
    const a = rng() * Math.PI * 2;
    ffSeeds[i * 4] = Math.cos(a) * r;
    ffSeeds[i * 4 + 1] = 0.45 + rng() * 2.4;
    ffSeeds[i * 4 + 2] = Math.sin(a) * r;
    ffSeeds[i * 4 + 3] = rng() * 6.283;
  }
  ffGeom.setAttribute('ffSeed', new THREE.InstancedBufferAttribute(ffSeeds, 4));

  const ffSeed = attribute('ffSeed', 'vec4');
  const ffDrift = vec3(
    sin(time.mul(0.55).add(ffSeed.w)).mul(0.85),
    sin(time.mul(0.9).add(ffSeed.w.mul(1.7))).mul(0.35),
    cos(time.mul(0.48).add(ffSeed.w.mul(1.3))).mul(0.85),
  );
  const nightVis = float(1).sub(smoothstep(0.08, 0.48, ctx.sun.strength));
  const blink = sin(time.mul(2.1).add(ffSeed.w.mul(3.1))).mul(0.5).add(0.5).pow(2.2);
  const ffGlow = nightVis.mul(blink.mul(0.85).add(0.15));

  const ffMat = new THREE.MeshBasicNodeMaterial({
    name: 'meadow-fireflies',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  ffMat.userData.trace = false;
  ffMat.positionNode = positionLocal.mul(ffGlow.max(0.001)).add(ffSeed.xyz).add(ffDrift);
  ffMat.colorNode = vec4(vec3(3.4, 4.2, 1.1).mul(ffGlow), ffGlow);

  const fireflies = new THREE.InstancedMesh(ffGeom, ffMat, fireflyCount);
  fireflies.frustumCulled = false;
  fireflies.userData.trace = false;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < fireflyCount; i++) fireflies.setMatrixAt(i, ident);
  fireflies.instanceMatrix.needsUpdate = true;
  scene.add(fireflies);

  // Hero wind-swaying meadow tree framing the left background
  const tree = createProceduralTree({
    scene,
    position: [-7.4, 0, -6.8],
    scale: 1.32,
    rotationY: 0.6,
    leafRGB: [78, 128, 48],
    highlightRGB: [158, 182, 68],
    sunDir: sky.sunDir,
    env,
    lightSets,
    wind: quality.wind,
    seed: 108,
    ctx,
  });

  // Mossy meadow boulders
  const boulderMat = new THREE.MeshStandardNodeMaterial({
    name: 'meadow-boulder',
    color: '#6b6a60',
    roughness: 0.88,
    metalness: 0.02,
    envMap: env,
    lightsNode: dynamicLights,
  });
  for (const [bx, bz, s] of [[6.8, -5.2, 1.15], [-9.2, 3.8, 0.9], [9.5, 4.4, 0.75]]) {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 1), boulderMat);
    rock.position.set(bx, s * 0.42, bz);
    rock.scale.set(1.25, 0.7, 1.05);
    rock.rotation.set(0.2, bx, 0.15);
    rock.castShadow = rock.receiveShadow = true;
    scene.add(rock);
    stillMeshes.push(rock);
  }

  // Gentle low-lying morning/afternoon meadow volumetric mist
  const meadowMist = createVolumetricFogVolume({
    size: [36, 4.5, 36],
    position: [0, 2.0, -4],
    colour: '#e9dec8',
    config: { steps: 20, density: 0.045, scattering: 1.15, noiseScale: 0.09, noiseSpeed: 0.06, heightFade: 0.55 },
    lightsNode: lights([sky.sun, ...extraLights]),
  });
  if (volumetricScene) volumetricScene.add(meadowMist.mesh);

  // Local `.glb` / `.gltf` loader + turntable/scale/height state
  const loader = new GLTFLoader();
  let loadedModel = null;
  let loadedMixer = null;
  let glbScaleMult = 1.0;
  let glbHeightOffset = 0.0;
  let glbTurntable = false;
  let baseFitScale = 1.0;
  let baseRestY = 0;

  function applyGLBTransform() {
    if (!loadedModel) return;
    loadedModel.scale.setScalar(baseFitScale * glbScaleMult);
    loadedModel.position.y = baseRestY * glbScaleMult + plinthTopY * (1 - glbScaleMult) + glbHeightOffset;
    loadedModel.updateMatrixWorld(true);
  }

  function clearGLB() {
    if (loadedMixer) { loadedMixer.stopAllAction(); loadedMixer = null; }
    if (loadedModel) {
      glbRoot.remove(loadedModel);
      loadedModel.traverse((o) => {
        if (o.geometry && o.geometry.dispose) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) if (m && m.dispose) m.dispose();
        }
      });
      loadedModel = null;
    }
    glbRoot.rotation.y = 0;
    placeholderGroup.visible = true;
  }

  async function loadGLBFile(file) {
    const buffer = await file.arrayBuffer();
    const gltf = await new Promise((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
    clearGLB();

    const model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
    if (!model) throw new Error('GLB contains no scene root.');

    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    baseFitScale = 2.6 / maxDim;
    model.scale.multiplyScalar(baseFitScale);
    model.updateMatrixWorld(true);

    const fittedBox = new THREE.Box3().setFromObject(model);
    const center = fittedBox.getCenter(new THREE.Vector3());
    model.position.x -= center.x;
    model.position.z -= center.z;
    baseRestY = model.position.y + (plinthTopY - fittedBox.min.y);
    model.position.y = baseRestY;
    model.updateMatrixWorld(true);

    const prep = prepareGLTF(model, null, {
      env,
      lightsNode: dynamicLights,
      context: ctx,
    });
    // prepareGLTF leaves lightsNode alone; this studio scene lights the model with its own set.
    model.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (m && m.isNodeMaterial && !m.lightsNode) m.lightsNode = dynamicLights;
      }
    });

    glbRoot.add(model);
    loadedModel = model;
    glbRoot.rotation.y = 0;
    applyGLBTransform();
    placeholderGroup.visible = false;

    if (gltf.animations && gltf.animations.length) {
      loadedMixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) loadedMixer.clipAction(clip).play();
    }

    let meshCount = 0;
    model.traverse((o) => { if (o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) meshCount++; });
    return { model, meshes: meshCount, upgraded: prep.upgradedMaterials.length, report: prep.report };
  }

  function setStudioRig(on) {
    const active = !!on;
    studioKey.setIntensity(active ? 14 : 0);
    studioFill.setIntensity(active ? 10 : 0);
    studioRim.setIntensity(active ? 11 : 0);
    studioPanels.forEach((p) => { p.visible = active; });
  }

  return {
    stillMeshes,
    depthMeshes: [...stillMeshes, ground, tree.trunkMesh],
    glowingMeshes: studioPanels,
    mirrorMoving: [sky.dome, placeholderGroup, glbRoot, tree.group],
    mirrorLamps: [],
    mirrorPlane: 0,
    volumetricVolumes: [meadowMist],
    loadGLBFile,
    clearGLB,
    setGLBScale: (s) => { glbScaleMult = Math.max(0.2, Math.min(4, +s || 1)); applyGLBTransform(); },
    setGLBHeightOffset: (y) => { glbHeightOffset = Math.max(-2, Math.min(3, +y || 0)); applyGLBTransform(); },
    setGLBTurntable: (on) => { glbTurntable = !!on; },
    setStudioRig,
    update(t, dt, _camera, contactGroup) {
      if (placeholderGroup.visible) {
        torus.rotation.y = t * 0.35;
        ring.rotation.y = -t * 0.25;
      } else if (glbTurntable && dt > 0 && dt < 1) {
        glbRoot.rotation.y += dt * 0.45;
      }
      if (loadedMixer && dt > 0 && dt < 1) {
        loadedMixer.update(dt);
      }
      contactGroup.begin();
      contactGroup.add(-7.4, 0, -6.8, 2.2, 0, 0.55);
      contactGroup.add(0, plinthTopY, 0, 1.35, 0, 0.45);
    },
  };
}
