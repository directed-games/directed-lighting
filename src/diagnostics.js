// Guardrails & visual diagnostics for WebGPU lighting:
// - WebGPU 16-Sampler Budget Doctor (`inspectMaterials`)
// - Live visual debug view modes (`lit`, `albedo`, `normals`, `metalrough`, `ao`, `sampler-heatmap`, `pbr-validator`)
// - Post-process Look-Dev overlays (`arriFalseColorNode`, `channelClippingNode`)
// - Camera-anchored or world-placed 4-sphere Look-Dev Calibration Rig (`createCalibrationRig`)
import * as THREE from 'three/webgpu';
import {
  Fn, normalWorld, vec4, vec3, float, luminance, log, clamp, mix, select, step, texture, uv,
} from 'three/tsl';

export const SAMPLER_BUDGET_LIMIT = 16;
export const DEBUG_VIEWS = ['lit', 'albedo', 'normals', 'metalrough', 'ao', 'sampler-heatmap', 'pbr-validator'];
export const POST_OVERLAYS = ['none', 'false-color', 'clipping'];

/**
 * ARRI LogC3 (EI 800) False-Color diagnostic TSL node.
 * Maps linear HDR radiance through ARRI LogC3 onto ARRI's exact categorical IRE zones:
 * - Purple (0.0%–10.0%): noise floor
 * - Blue (10.0%–12.3%): shadow edge
 * - Green (38.0%–40.1%): 18% middle grey
 * - Pink (45.3%–47.5%): +1 stop skin tone
 * - Yellow (90.5%–92.9%): -2/3 stop highlight warning
 * - Red (92.9%–100%+): highlight clip
 * Non-band regions display desaturated LogC3 luminance so scene framing stays legible.
 */
export const arriFalseColorNode = Fn(([hdrRgb]) => {
  const luma = luminance(hdrRgb.max(vec3(0)));
  // ARRI LogC3 EI 800: c * log10(a * x + b) + d, with log10(v) = ln(v) / ln(10)
  const log10Val = log(luma.mul(5.555556).add(0.052272).max(1e-5)).div(Math.LN10);
  const ire = clamp(log10Val.mul(0.247190).add(0.385537), 0, 1);

  const gray = vec3(ire.mul(0.75));
  let col = gray;
  col = select(ire.lessThan(0.100), vec3(0.48, 0.10, 0.72), col); // Purple noise floor
  col = select(ire.greaterThanEqual(0.100).and(ire.lessThan(0.123)), vec3(0.10, 0.36, 0.92), col); // Blue shadow edge
  col = select(ire.greaterThanEqual(0.380).and(ire.lessThan(0.401)), vec3(0.14, 0.78, 0.24), col); // Green 18% middle grey
  col = select(ire.greaterThanEqual(0.453).and(ire.lessThan(0.475)), vec3(0.95, 0.56, 0.72), col); // Pink +1 stop
  col = select(ire.greaterThanEqual(0.905).and(ire.lessThan(0.929)), vec3(0.96, 0.88, 0.14), col); // Yellow -2/3 stop
  col = select(ire.greaterThanEqual(0.929), vec3(0.94, 0.12, 0.12), col); // Red clip
  return col;
});

/**
 * Per-channel clipping diagnostic TSL node.
 * Highlights any pixel where individual R, G, or B channels reach or exceed `threshold` (default 0.995)
 * so saturated stage/neon lights that clip one channel never hide behind a luminance meter.
 */
export const channelClippingNode = Fn(([rgb, threshold = float(0.995)]) => {
  const rClip = step(threshold, rgb.r);
  const gClip = step(threshold, rgb.g);
  const bClip = step(threshold, rgb.b);
  const anyClip = rClip.max(gClip).max(bClip);
  const base = vec3(luminance(rgb).mul(0.35));
  const clipCol = vec3(rClip, gClip, bClip);
  return mix(base, clipCol, anyClip);
});

const STANDARD_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'lightMap',
  'bumpMap',
  'displacementMap',
  'alphaMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'iridescenceMap',
  'iridescenceThicknessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularIntensityMap',
  'specularColorMap',
  'transmissionMap',
  'thicknessMap',
];

/** Recursively counts unique TextureNode references attached to a NodeMaterial's custom TSL slots. */
function countCustomNodeTextures(mat) {
  const seenNodes = new Set();
  const seenTex = new Set();
  const roots = [
    mat.colorNode,
    mat.normalNode,
    mat.roughnessNode,
    mat.metalnessNode,
    mat.emissiveNode,
    mat.aoNode,
    mat.opacityNode,
    mat.fragmentNode,
    mat.positionNode,
  ];
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 24 || seenNodes.has(node)) return;
    seenNodes.add(node);
    if (node.isTextureNode && node.value && node.value.isTexture) {
      seenTex.add(node.value.uuid);
    }
    for (const k of Object.keys(node)) {
      if (k === 'value' || k === 'parent' || k === 'material' || k.startsWith('_')) continue;
      const v = node[k];
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) {
        for (const item of v) walk(item, depth + 1);
      } else if (v.isNode) {
        walk(v, depth + 1);
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return seenTex.size;
}

/** Samplers the scene's lights add to every lit material: LTC tables, IES and cookie maps, shadowed spots. */
function countLightSamplers(scene) {
  let samplers = 0;
  let hasRectArea = false;
  const maps = new Set();
  if (!scene) return 0;
  scene.traverse((o) => {
    if (!o.isLight) return;
    if (o.isRectAreaLight && !hasRectArea) {
      hasRectArea = true;
      samplers += 2; // LTC_1 + LTC_2
    }
    if (o.iesMap && o.iesMap.isTexture && !maps.has(o.iesMap.uuid)) {
      maps.add(o.iesMap.uuid);
      samplers += 1;
    }
    if (o.map && o.map.isTexture && !maps.has(o.map.uuid)) {
      maps.add(o.map.uuid);
      samplers += 1;
    }
    if (o.isSpotLight && o.castShadow) samplers += 1;
  });
  return samplers;
}

/**
 * One material's estimate: its texture slots, custom node textures, its environment (its envMap, or for a lit
 * material the scene's environment), the viewport copy that transmission samples, and (lit) shadow and light
 * samplers. `sceneInfo`: `{ lightSamplers, environment }` of the scene it is drawn in.
 */
function estimate(m, { lightSamplers = 0, environment = null } = {}, { envOverhead = 1, shadowOverhead = 1, aoOverhead = 0 } = {}) {
  const slots = [];
  const uniqueTexIds = new Set();
  for (const slot of STANDARD_TEXTURE_SLOTS) {
    if (m[slot] && m[slot].isTexture) {
      slots.push(slot);
      uniqueTexIds.add(m[slot].uuid);
    }
  }
  const customNodeTextures = m.isNodeMaterial ? countCustomNodeTextures(m) : 0;
  const baseTextures = Math.max(slots.length, uniqueTexIds.size) + customNodeTextures;
  const isLit = m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshStandardNodeMaterial || m.isMeshPhysicalNodeMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial;
  const env = m.envMap || (isLit && environment);
  const transmission = m.transmission > 0 ? 1 : 0;
  const overhead = (env ? envOverhead : 0) + transmission + (isLit ? shadowOverhead + aoOverhead + lightSamplers : 0);
  return { slots, customNodeTextures, estimatedSamplers: baseTextures + overhead };
}

const sceneInfoOf = (scene) => ({ lightSamplers: countLightSamplers(scene), environment: (scene && scene.environment) || null });

/**
 * Estimated samplers `material` binds per shader stage when drawn in `scene` (whose lights and environment add
 * to every lit material), the same estimate inspectMaterials reports.
 */
export function estimateMaterialSamplers(material, scene = null, options = {}) {
  return estimate(material, sceneInfoOf(scene), options).estimatedSamplers;
}

/**
 * Estimates per-material WebGPU sampler consumption across `scene` against the hard
 * 16-sampler per-stage WebGPU limit (Three.js r187 binds one sampler per filtered texture).
 */
export function inspectMaterials(scene, {
  maxSamplers = SAMPLER_BUDGET_LIMIT,
  warnAt = 12,
  envOverhead = 1,
  shadowOverhead = 1,
  aoOverhead = 0,
} = {}) {
  const unique = new Map();
  if (scene) {
    scene.traverse((o) => {
      if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || unique.has(m.uuid)) continue;
        unique.set(m.uuid, m);
      }
    });
  }
  const sceneInfo = sceneInfoOf(scene);

  const materials = [];
  let overBudget = 0, nearBudget = 0;

  for (const m of unique.values()) {
    const { slots, customNodeTextures, estimatedSamplers } = estimate(m, sceneInfo, { envOverhead, shadowOverhead, aoOverhead });

    let status = 'ok';
    if (estimatedSamplers > maxSamplers) { status = 'over'; overBudget++; }
    else if (estimatedSamplers >= warnAt) { status = 'warn'; nearBudget++; }

    materials.push({
      name: m.name || m.type || 'unnamed',
      type: m.type,
      uuid: m.uuid,
      slots,
      customNodeTextures,
      estimatedSamplers,
      status,
    });
  }

  materials.sort((a, b) => b.estimatedSamplers - a.estimatedSamplers);

  return {
    ok: overBudget === 0,
    limit: maxSamplers,
    warnAt,
    totalMaterials: materials.length,
    overBudget,
    nearBudget,
    maxEstimated: materials.length ? materials[0].estimatedSamplers : 0,
    materials,
  };
}

/**
 * Creates a live visual debug-view switcher (`lit`, `albedo`, `normals`, `metalrough`, `ao`,
 * `sampler-heatmap`, `pbr-validator`) that inspects geometry, real material PBR channels,
 * physically valid albedo/conductor ranges, and WebGPU sampler budgets with zero page reload.
 */
export function createDebugViewController(scene, { maxSamplers = SAMPLER_BUDGET_LIMIT } = {}) {
  let currentMode = 'lit';
  const savedMaterials = new Map();
  const heatmapMaterials = new Map();
  const modeMaterialCache = new Map();

  const normalsMat = new THREE.MeshBasicNodeMaterial({ name: 'debug-normals', fog: false });
  normalsMat.colorNode = vec4(normalWorld.normalize().mul(0.5).add(0.5), 1);

  const aoMat = new THREE.MeshStandardNodeMaterial({
    name: 'debug-ao',
    color: 0xffffff,
    roughness: 1,
    metalness: 0,
  });

  function heatmapColorFor(samplers) {
    if (samplers > maxSamplers) return 0xff2244; // crimson: OVER WebGPU 16-sampler limit
    if (samplers >= 13) return 0xff8822; // orange: danger zone
    if (samplers >= 9) return 0xeed030; // yellow: moderate
    return 0x2ec474; // emerald: healthy
  }

  function albedoNodeFor(mat) {
    const col = mat && mat.color ? mat.color : new THREE.Color(0xffffff);
    const base = vec3(col.r, col.g, col.b);
    if (mat && mat.map && mat.map.isTexture) return texture(mat.map, uv()).rgb.mul(base);
    return base;
  }

  function metalRoughNodesFor(mat) {
    const mVal = typeof (mat && mat.metalness) === 'number' ? mat.metalness : 0;
    const rVal = typeof (mat && mat.roughness) === 'number' ? mat.roughness : 1;
    const mNode = mat && mat.metalnessMap && mat.metalnessMap.isTexture
      ? texture(mat.metalnessMap, uv()).b.mul(mVal)
      : float(mVal);
    const rNode = mat && mat.roughnessMap && mat.roughnessMap.isTexture
      ? texture(mat.roughnessMap, uv()).g.mul(rVal)
      : float(rVal);
    return { mNode, rNode };
  }

  function getDiagnosticMaterial(mode, origMat) {
    const key = `${mode}:${origMat ? origMat.uuid : 'none'}`;
    if (modeMaterialCache.has(key)) return modeMaterialCache.get(key);
    const mat = new THREE.MeshBasicNodeMaterial({ name: `debug-${mode}`, fog: false });
    if (origMat && origMat.side !== undefined) mat.side = origMat.side;

    if (mode === 'albedo') {
      mat.colorNode = vec4(albedoNodeFor(origMat), 1);
    } else if (mode === 'metalrough') {
      const { mNode, rNode } = metalRoughNodesFor(origMat);
      mat.colorNode = vec4(mNode, rNode, float(0.15), 1);
    } else if (mode === 'pbr-validator') {
      const alb = albedoNodeFor(origMat);
      const { mNode } = metalRoughNodesFor(origMat);
      const luma = luminance(alb);
      const isConductor = mNode.greaterThan(0.8);
      const tooDarkDielectric = isConductor.not().and(luma.lessThan(0.04)); // < 50 sRGB charcoal
      const tooBrightDielectric = isConductor.not().and(luma.greaterThan(0.81)); // > 243 sRGB snow
      const darkMetal = isConductor.and(luma.lessThan(0.50)); // < 180 sRGB invalid conductor F0
      let col = vec3(luma.mul(0.55).add(0.12)); // valid PBR neutral
      col = select(tooDarkDielectric, vec3(0.12, 0.36, 0.96), col); // blue: too dark dielectric
      col = select(tooBrightDielectric, vec3(0.96, 0.14, 0.18), col); // red: too bright dielectric
      col = select(darkMetal, vec3(0.92, 0.18, 0.86), col); // magenta: invalid dark metal
      mat.colorNode = vec4(col, 1);
    }

    modeMaterialCache.set(key, mat);
    return mat;
  }

  function applyPerMaterialMode(mode) {
    scene.traverse((o) => {
      if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || !o.material) return;
      if (o.name === 'sky' || (o.material && o.material.name === 'sky')) return;
      savedMaterials.set(o, o.material);
      if (Array.isArray(o.material)) {
        o.material = o.material.map((m) => getDiagnosticMaterial(mode, m));
      } else {
        o.material = getDiagnosticMaterial(mode, o.material);
      }
    });
  }

  function restoreSaved() {
    for (const [mesh, mat] of savedMaterials.entries()) {
      mesh.material = mat;
    }
    savedMaterials.clear();
    scene.overrideMaterial = null;
  }

  function applySamplerHeatmap() {
    const report = inspectMaterials(scene, { maxSamplers });
    const byUuid = new Map(report.materials.map((r) => [r.uuid, r.estimatedSamplers]));
    scene.traverse((o) => {
      if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || !o.material) return;
      if (o.name === 'sky' || (o.material && o.material.name === 'sky')) return;
      const firstMat = Array.isArray(o.material) ? o.material[0] : o.material;
      const count = byUuid.get(firstMat.uuid) ?? 2;
      const hex = heatmapColorFor(count);
      if (!heatmapMaterials.has(hex)) {
        heatmapMaterials.set(hex, new THREE.MeshBasicNodeMaterial({ color: hex, fog: false }));
      }
      savedMaterials.set(o, o.material);
      o.material = heatmapMaterials.get(hex);
    });
  }

  function setMode(mode) {
    const next = DEBUG_VIEWS.includes(mode) ? mode : 'lit';
    if (next === currentMode) return currentMode;
    restoreSaved();
    currentMode = next;
    if (next === 'normals') scene.overrideMaterial = normalsMat;
    else if (next === 'albedo' || next === 'metalrough' || next === 'pbr-validator') applyPerMaterialMode(next);
    else if (next === 'ao') scene.overrideMaterial = aoMat;
    else if (next === 'sampler-heatmap') applySamplerHeatmap();
    return currentMode;
  }

  return {
    modes: DEBUG_VIEWS,
    get mode() { return currentMode; },
    setMode,
    inspect(opts) { return inspectMaterials(scene, { maxSamplers, ...opts }); },
    dispose() {
      restoreSaved();
      normalsMat.dispose();
      aoMat.dispose();
      for (const m of heatmapMaterials.values()) m.dispose();
      heatmapMaterials.clear();
      for (const m of modeMaterialCache.values()) m.dispose();
      modeMaterialCache.clear();
    },
  };
}

/**
 * Toggleable 4-sphere Look-Dev Calibration Rig (18% middle grey, charcoal 0.04, snow white 0.81,
 * and mirror chrome) for objective exposure, white-balance, and IBL inspection.
 * Can be placed in world space or attached directly to a camera (`attachTo(camera)`).
 */
export function createCalibrationRig({
  radius = 0.14,
  spacing = 0.34,
  offset = [0, -0.42, -1.6],
  visible = true,
} = {}) {
  const group = new THREE.Group();
  group.name = 'calibration-sphere-rig';
  group.visible = !!visible;

  const geom = new THREE.SphereGeometry(radius, 32, 24);
  const specs = [
    { name: 'cal-charcoal-04', color: new THREE.Color().setRGB(0.04, 0.04, 0.04), roughness: 0.92, metalness: 0 },
    { name: 'cal-middle-grey-18', color: new THREE.Color().setRGB(0.18, 0.18, 0.18), roughness: 0.85, metalness: 0 },
    { name: 'cal-snow-81', color: new THREE.Color().setRGB(0.81, 0.81, 0.81), roughness: 0.85, metalness: 0 },
    { name: 'cal-chrome', color: new THREE.Color().setRGB(0.95, 0.95, 0.95), roughness: 0.02, metalness: 1.0 },
  ];

  const startX = -((specs.length - 1) * spacing) * 0.5;
  const meshes = specs.map((spec, idx) => {
    const mat = new THREE.MeshStandardNodeMaterial({
      name: spec.name,
      color: spec.color,
      roughness: spec.roughness,
      metalness: spec.metalness,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = spec.name;
    mesh.position.set(startX + idx * spacing, 0, 0);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.userData.trace = false;
    group.add(mesh);
    return mesh;
  });

  return {
    group,
    meshes,
    get visible() { return group.visible; },
    setVisible(on) { group.visible = !!on; },
    attachTo(camera) {
      if (!camera) return;
      camera.add(group);
      group.position.set(offset[0], offset[1], offset[2]);
    },
    placeAt(position) {
      group.position.set(position[0], position[1], position[2]);
    },
    dispose() {
      group.removeFromParent();
      geom.dispose();
      for (const m of meshes) m.material.dispose();
    },
  };
}
