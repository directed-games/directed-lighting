// Procedural multi-branch hero tree with furrowed bark PBR maps and wind-swaying,
// backlit-translucent alpha-tested leaf-cluster canopy driven by `directed-lighting`'s unified wind.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  setInstanceWind,
  createFoliageMaterial,
  swayFoliage,
  FOLIAGE_PRESETS,
} from '../src/index.js';
import { makeProceduralPBR } from './textures.js';

/** Generates a botanical leaf-spray alpha-cutout albedo & normal texture (zero external files). */
function makeLeafClusterTextures({ leafRGB = [82, 128, 54], highlightRGB = [128, 168, 72], size = 256 } = {}) {
  const alb = new Uint8Array(size * size * 4);
  const nrm = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    nrm[i * 4] = 128; nrm[i * 4 + 1] = 128; nrm[i * 4 + 2] = 255; nrm[i * 4 + 3] = 255;
  }

  // Deterministic spray of overlapping almond-shaped leaves radiating off a central twig
  let seed = 42;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const leaves = [];
  for (let i = 0; i < 34; i++) {
    const a = (i / 34) * Math.PI * 2 + (rnd() - 0.5) * 0.45;
    const dist = 0.08 + Math.sqrt(rnd()) * 0.34;
    leaves.push({
      cx: 0.5 + Math.cos(a) * dist,
      cy: 0.5 + Math.sin(a) * dist,
      ang: a + (rnd() - 0.5) * 0.7,
      rx: 0.11 + rnd() * 0.06,
      ry: 0.048 + rnd() * 0.025,
      tone: 0.72 + rnd() * 0.48,
      mixHi: rnd(),
    });
  }

  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / (size - 1), v = 1 - y / (size - 1);
    let bestA = 0, r = 0, g = 0, b = 0, nx = 0, ny = 0;

    // Subtle dark wooden twigs from center
    const du = u - 0.5, dv = v - 0.5;
    const rDist = Math.hypot(du, dv);
    if (rDist < 0.34 && Math.abs(Math.sin(Math.atan2(dv, du) * 3)) < 0.055) {
      bestA = 0.9;
      r = 72; g = 54; b = 38;
    }

    for (const L of leaves) {
      const dx = u - L.cx, dy = v - L.cy;
      const ca = Math.cos(L.ang), sa = Math.sin(L.ang);
      const lx = (dx * ca + dy * sa) / L.rx;
      const ly = (-dx * sa + dy * ca) / L.ry;
      // Almond silhouette tapering at both ends
      const d = lx * lx + ly * ly * (1 + 0.35 * Math.abs(lx));
      if (d < 1.0) {
        const edge = Math.min(1, (1 - d) * 6.0);
        if (edge >= bestA) {
          bestA = edge;
          const vein = 1 - 0.18 * Math.exp(-Math.abs(ly) * 8);
          const shade = L.tone * vein * (0.85 + 0.15 * (1 - d));
          r = (leafRGB[0] * (1 - L.mixHi) + highlightRGB[0] * L.mixHi) * shade;
          g = (leafRGB[1] * (1 - L.mixHi) + highlightRGB[1] * L.mixHi) * shade;
          b = (leafRGB[2] * (1 - L.mixHi) + highlightRGB[2] * L.mixHi) * shade;
          nx = (dx / L.rx) * 0.45;
          ny = (dy / L.ry) * 0.45;
        }
      }
    }

    const i = (y * size + x) * 4;
    alb[i] = Math.min(255, Math.max(0, Math.round(r)));
    alb[i + 1] = Math.min(255, Math.max(0, Math.round(g)));
    alb[i + 2] = Math.min(255, Math.max(0, Math.round(b)));
    alb[i + 3] = Math.min(255, Math.max(0, Math.round(bestA * 255)));

    const nl = Math.hypot(nx, ny, 1);
    nrm[i] = Math.round(((nx / nl) * 0.5 + 0.5) * 255);
    nrm[i + 1] = Math.round(((ny / nl) * 0.5 + 0.5) * 255);
    nrm[i + 2] = Math.round(((1 / nl) * 0.5 + 0.5) * 255);
  }

  const make = (data, srgb) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  };
  return { albedo: make(alb, true), normal: make(nrm, false) };
}

/** Builds a tapered cylinder segment between points `a` and `b`. */
function branchSegment(a, b, rBottom, rTop, radialSegs = 8) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geom = new THREE.CylinderGeometry(rTop, rBottom, len, radialSegs, 1, false);
  geom.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const m = new THREE.Matrix4().compose(a, q, new THREE.Vector3(1, 1, 1));
  geom.applyMatrix4(m);
  return geom;
}

/**
 * Builds a complete sculptural procedural tree (curved trunk + forked limbs + layered wind-swaying
 * backlit foliage crown) and adds it to `scene`.
 */
export function createProceduralTree({
  scene,
  position = [0, 0, 0],
  scale = 1.0,
  rotationY = 0,
  leafRGB = [76, 124, 52],
  highlightRGB = [138, 174, 72],
  sunDir,
  env = null,
  lightSets = {},
  wind = true,
  seed = 17,
  ctx,
} = {}) {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };

  const woodParts = [];
  const crownTips = [];

  // Gently curving trunk in 4 segments
  const trunkPts = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.08, 1.1, -0.05),
    new THREE.Vector3(-0.06, 2.3, 0.08),
    new THREE.Vector3(0.04, 3.4, 0.02),
  ];
  const trunkRadii = [0.34, 0.25, 0.19, 0.14];
  for (let i = 0; i < trunkPts.length - 1; i++) {
    woodParts.push(branchSegment(trunkPts[i], trunkPts[i + 1], trunkRadii[i], trunkRadii[i + 1], 10));
  }

  // Primary & secondary forked boughs radiating into a broad natural canopy
  const boughCount = 6;
  for (let i = 0; i < boughCount; i++) {
    const yaw = (i / boughCount) * Math.PI * 2 + (rnd() - 0.5) * 0.45;
    const startH = i < 2 ? 2.45 : 3.2;
    const basePt = new THREE.Vector3(0, startH, 0).lerp(trunkPts[trunkPts.length - 1], 0.45);
    const reach = 1.7 + rnd() * 0.9;
    const rise = 1.1 + rnd() * 0.9;
    const midPt = new THREE.Vector3(
      basePt.x + Math.cos(yaw) * reach * 0.55,
      basePt.y + rise * 0.55,
      basePt.z + Math.sin(yaw) * reach * 0.55,
    );
    const tipPt = new THREE.Vector3(
      basePt.x + Math.cos(yaw) * reach,
      basePt.y + rise,
      basePt.z + Math.sin(yaw) * reach,
    );
    woodParts.push(branchSegment(basePt, midPt, 0.12, 0.075, 7));
    woodParts.push(branchSegment(midPt, tipPt, 0.075, 0.038, 6));
    crownTips.push({ pos: tipPt, radius: 1.15 + rnd() * 0.35 });

    // Fork two secondary twigs off each bough
    for (let f = -1; f <= 1; f += 2) {
      const subYaw = yaw + f * (0.48 + rnd() * 0.25);
      const subLen = 0.9 + rnd() * 0.55;
      const subTip = new THREE.Vector3(
        midPt.x + Math.cos(subYaw) * subLen,
        midPt.y + 0.55 + rnd() * 0.5,
        midPt.z + Math.sin(subYaw) * subLen,
      );
      woodParts.push(branchSegment(midPt, subTip, 0.06, 0.025, 5));
      crownTips.push({ pos: subTip, radius: 0.95 + rnd() * 0.35 });
    }
  }
  // Upper crown apex tip
  crownTips.push({ pos: new THREE.Vector3(0, 5.2, 0), radius: 1.35 });

  const trunkGeom = mergeGeometries(woodParts);
  for (const g of woodParts) g.dispose();
  trunkGeom.computeBoundingSphere();

  const barkTex = makeProceduralPBR({ baseHex: '#594433', mortarHex: '#2b1f17', rough: 0.92, scale: 8, pattern: 'corrugated' });
  const trunkMat = new THREE.MeshStandardNodeMaterial({
    name: 'tree-bark',
    map: barkTex.albedo,
    normalMap: barkTex.normal,
    roughness: 0.9,
    metalness: 0,
    envMap: env,
    lightsNode: lightSets.dynamic || null,
  });

  // Build layered botanical leaf-cluster cards around every branch tip
  const crownCenter = new THREE.Vector3(0, 4.1, 0);
  const leafPlanes = [];
  for (const cluster of crownTips) {
    const cardsInCluster = 6;
    for (let c = 0; c < cardsInCluster; c++) {
      const sz = cluster.radius * (0.85 + rnd() * 0.45);
      const p = new THREE.PlaneGeometry(sz, sz, 1, 1);
      const ox = (rnd() - 0.5) * cluster.radius * 0.75;
      const oy = (rnd() - 0.4) * cluster.radius * 0.55;
      const oz = (rnd() - 0.5) * cluster.radius * 0.75;
      const cardPos = new THREE.Vector3(cluster.pos.x + ox, cluster.pos.y + oy, cluster.pos.z + oz);
      const outDir = cardPos.clone().sub(crownCenter).normalize();

      // Orient card outward with organic random tilt so canopy reads full from every angle
      const euler = new THREE.Euler((rnd() - 0.5) * 1.4, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.4);
      const m = new THREE.Matrix4().compose(cardPos, new THREE.Quaternion().setFromEuler(euler), new THREE.Vector3(1, 1, 1));
      p.applyMatrix4(m);

      // Bend vertex normals outward from crown heart so the entire canopy shades as a soft volume
      const posAttr = p.attributes.position, nrmAttr = p.attributes.normal;
      const colData = new Float32Array(posAttr.count * 4);
      const distFromHeart = cardPos.distanceTo(crownCenter);
      const ao = Math.min(1, Math.max(0.28, distFromHeart / 2.6));
      const tone = 0.25 + rnd() * 0.75;
      const windWeight = Math.min(1, Math.max(0.15, (cardPos.y - 2.0) / 3.4));
      const phase = rnd();
      for (let v = 0; v < posAttr.count; v++) {
        nrmAttr.setXYZ(v, outDir.x, Math.max(0.15, outDir.y), outDir.z);
        colData[v * 4] = ao;
        colData[v * 4 + 1] = tone;
        colData[v * 4 + 2] = windWeight;
        colData[v * 4 + 3] = phase;
      }
      p.setAttribute('color', new THREE.BufferAttribute(colData, 4));
      leafPlanes.push(p);
    }
  }

  const canopyGeom = mergeGeometries(leafPlanes);
  for (const g of leafPlanes) g.dispose();
  canopyGeom.computeBoundingSphere();
  setInstanceWind(canopyGeom, [{ at: position, rot: rotationY }]);

  const leafTex = makeLeafClusterTextures({ leafRGB, highlightRGB });
  const canopyMat = createFoliageMaterial({
    name: 'tree-canopy',
    albedo: leafTex.albedo,
    normal: leafTex.normal,
    preset: {
      ...FOLIAGE_PRESETS.leaf,
      alphaTest: 0.36,
      alphaFar: 0.16,
      backlit: 0.95,
      backlitPower: 2.4,
      backlitLeafy: 1.0,
      backlitTint: [1.0, 0.96, 0.55],
    },
    sunDir,
    lightSets,
    sway: wind
      ? (mat, data) => swayFoliage(mat, { crown: [0, 3.0, 0], reach: 3.0, weight: data.b, config: { lean: 0.26, lift: 0.08, rustle: 0.032, rustleRate: 4.8 }, context: ctx })
      : null,
    context: ctx,
  });

  const group = new THREE.Group();
  group.name = 'hero-tree';
  group.position.set(position[0], position[1], position[2]);
  group.rotation.y = rotationY;
  group.scale.setScalar(scale);

  const trunkMesh = new THREE.Mesh(trunkGeom, trunkMat);
  trunkMesh.castShadow = trunkMesh.receiveShadow = true;
  const canopyMesh = new THREE.InstancedMesh(canopyGeom, canopyMat, 1);
  canopyMesh.setMatrixAt(0, new THREE.Matrix4());
  canopyMesh.instanceMatrix.needsUpdate = true;
  canopyMesh.castShadow = canopyMesh.receiveShadow = true;

  group.add(trunkMesh, canopyMesh);
  scene.add(group);

  return { group, trunkMesh, canopyMesh };
}
