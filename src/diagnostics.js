// Guardrails & visual diagnostics for WebGPU lighting:
// - WebGPU 16-Sampler Budget Doctor (`inspectMaterials`)
// - Live visual debug view modes (`lit`, `albedo`, `normals`, `metalrough`, `ao`, `sampler-heatmap`)
import * as THREE from 'three/webgpu';
import { normalWorld, vec4, vec3, float, metalness, roughness, diffuseColor } from 'three/tsl';

export const SAMPLER_BUDGET_LIMIT = 16;
export const DEBUG_VIEWS = ['lit', 'albedo', 'normals', 'metalrough', 'ao', 'sampler-heatmap'];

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
 * Creates a live visual debug-view switcher (`lit`, `albedo`, `normals`, `metalrough`, `ao`, `sampler-heatmap`)
 * that inspects geometry, PBR channels, and WebGPU sampler budgets with zero page reload.
 */
export function createDebugViewController(scene, { maxSamplers = SAMPLER_BUDGET_LIMIT } = {}) {
  let currentMode = 'lit';
  const savedMaterials = new Map();
  const heatmapMaterials = new Map();

  const normalsMat = new THREE.MeshBasicNodeMaterial({ name: 'debug-normals', fog: false });
  normalsMat.colorNode = vec4(normalWorld.normalize().mul(0.5).add(0.5), 1);

  const albedoMat = new THREE.MeshBasicNodeMaterial({ name: 'debug-albedo', fog: false });
  albedoMat.colorNode = vec4(diffuseColor.rgb, 1);

  const metalRoughMat = new THREE.MeshBasicNodeMaterial({ name: 'debug-metalrough', fog: false });
  metalRoughMat.colorNode = vec4(metalness, roughness, float(0.15), 1);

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
    else if (next === 'albedo') scene.overrideMaterial = albedoMat;
    else if (next === 'metalrough') scene.overrideMaterial = metalRoughMat;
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
      albedoMat.dispose();
      metalRoughMat.dispose();
      aoMat.dispose();
      for (const m of heatmapMaterials.values()) m.dispose();
      heatmapMaterials.clear();
    },
  };
}
