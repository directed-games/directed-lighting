// In-Engine WebGPU GPU Lightmap Baker wrapping Three.js r187 `LightMapper` + `VXGIVolume` (`vxgiIrradiance`)
// and automatic `uv1` atlas packing so static scene geometry can bake progressive HDR diffuse GI lightmaps
// directly on the GPU without offline external tools.
import * as THREE from 'three/webgpu';
import { LightMapper } from 'three/addons/lighting/LightMapper.js';
import { VXGIVolume } from 'three/addons/lighting/vxgi/VXGIVolume.js';
import { vxgiIrradiance } from 'three/addons/lighting/vxgi/VXGIIrradiance.js';
import { collectTraceableMeshes } from './raytracing.js';

export const LIGHTMAP_DEFAULTS = {
  size: 512,
  vxgiResolution: 64,
  vxgiBounces: 1,
  coneCount: 8,
  maxSamples: 64,
  samplesPerFrame: 2,
  lightMapIntensity: 1.0,
  atlasPadding: 0.015,
};

/**
 * Ensures every mesh in `meshes` has non-overlapping `uv1` lightmap atlas coordinates.
 * Meshes that already supply `uv1` are left untouched unless `force = true`.
 * Geometries are cloned when shared across meshes so each static instance gets its own atlas cell.
 */
export function ensureLightmapUVs(meshes, { padding = LIGHTMAP_DEFAULTS.atlasPadding, force = false } = {}) {
  const count = meshes.length;
  if (!count) return { packed: 0, skipped: 0 };
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const cellW = 1 / cols;
  const cellH = 1 / rows;
  const padX = Math.min(cellW * 0.18, padding);
  const padY = Math.min(cellH * 0.18, padding);

  const seenGeoms = new Set();
  let packed = 0, skipped = 0;

  meshes.forEach((mesh, idx) => {
    if (!mesh.geometry || !mesh.geometry.attributes || !mesh.geometry.attributes.position) {
      skipped++;
      return;
    }
    if (mesh.geometry.attributes.uv1 && !force) {
      skipped++;
      return;
    }
    if (seenGeoms.has(mesh.geometry)) {
      mesh.geometry = mesh.geometry.clone();
    }
    seenGeoms.add(mesh.geometry);

    const geom = mesh.geometry;
    const pos = geom.attributes.position;
    const uv0 = geom.attributes.uv;
    const uv1 = new Float32Array(pos.count * 2);

    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const u0 = col * cellW + padX;
    const v0 = row * cellH + padY;
    const uSpan = Math.max(1e-4, cellW - padX * 2);
    const vSpan = Math.max(1e-4, cellH - padY * 2);

    if (uv0) {
      // Normalize existing uv0 range into [0, 1] and place inside this mesh's atlas cell
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        const u = uv0.getX(i), v = uv0.getY(i);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const du = Math.max(1e-5, maxU - minU);
      const dv = Math.max(1e-5, maxV - minV);
      for (let i = 0; i < pos.count; i++) {
        uv1[i * 2] = u0 + ((uv0.getX(i) - minU) / du) * uSpan;
        uv1[i * 2 + 1] = v0 + ((uv0.getY(i) - minV) / dv) * vSpan;
      }
    } else {
      // Box-project positions onto the cell using bounding box
      geom.computeBoundingBox();
      const bb = geom.boundingBox;
      const sx = Math.max(1e-4, bb.max.x - bb.min.x);
      const sy = Math.max(1e-4, bb.max.y - bb.min.y);
      const sz = Math.max(1e-4, bb.max.z - bb.min.z);
      for (let i = 0; i < pos.count; i++) {
        const nx = (pos.getX(i) - bb.min.x) / sx;
        const ny = (pos.getY(i) - bb.min.y) / sy;
        const nz = (pos.getZ(i) - bb.min.z) / sz;
        uv1[i * 2] = u0 + (nx * 0.7 + ny * 0.3) * uSpan;
        uv1[i * 2 + 1] = v0 + (nz * 0.7 + ny * 0.3) * vSpan;
      }
    }

    geom.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    packed++;
  });

  return { packed, skipped };
}

/**
 * Creates a progressive GPU lightmap baker on Three.js r187 WebGPU (`LightMapper` + `VXGIVolume`).
 * Bakes indirect diffuse bounce irradiance (and optional direct lights) into a linear HalfFloat
 * lightmap texture (`uv1`) that can be applied live to all static scene meshes.
 */
export function createGPULightMapper({
  renderer,
  scene,
  meshes: explicitMeshes = null,
  size = LIGHTMAP_DEFAULTS.size,
  vxgiResolution = LIGHTMAP_DEFAULTS.vxgiResolution,
  vxgiBounces = LIGHTMAP_DEFAULTS.vxgiBounces,
  coneCount = LIGHTMAP_DEFAULTS.coneCount,
  maxSamples = LIGHTMAP_DEFAULTS.maxSamples,
  directLights = [],
  irradianceNode = null,
  lightMapIntensity = LIGHTMAP_DEFAULTS.lightMapIntensity,
  autoEnsureUV1 = true,
  forceUV1 = false,
} = {}) {
  const targetMeshes = (explicitMeshes ? [...explicitMeshes] : collectTraceableMeshes(scene))
    .filter((m) => m.isMesh && !m.isInstancedMesh && !m.isSkinnedMesh);

  let vxgiVolume = null;
  let mapper = null;
  let prepared = false;
  let applied = false;
  const prevLightMaps = new WeakMap();

  function prepare() {
    if (prepared) return;
    if (!targetMeshes.length) {
      throw new Error('createGPULightMapper: no static non-instanced meshes available to bake.');
    }
    if (autoEnsureUV1) ensureLightmapUVs(targetMeshes, { force: forceUV1 });

    let sampler = irradianceNode;
    if (!sampler) {
      vxgiVolume = new VXGIVolume(vxgiResolution);
      vxgiVolume.bounces = vxgiBounces;
      vxgiVolume.update(renderer, scene);
      sampler = vxgiIrradiance(vxgiVolume, { coneCount });
    }

    mapper = new LightMapper(renderer, size, sampler, { lights: directLights });
    mapper.addObjects(targetMeshes);
    prepared = true;
  }

  function apply(intensity = lightMapIntensity) {
    if (!mapper) return;
    for (const m of targetMeshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!mat) continue;
        if (!prevLightMaps.has(mat)) {
          prevLightMaps.set(mat, { lightMap: mat.lightMap || null, lightMapIntensity: mat.lightMapIntensity ?? 1 });
        }
        mat.lightMap = mapper.texture;
        mat.lightMapIntensity = intensity;
        mat.needsUpdate = true;
      }
    }
    applied = true;
  }

  function clear() {
    if (!applied) return;
    for (const m of targetMeshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!mat || !prevLightMaps.has(mat)) continue;
        const prev = prevLightMaps.get(mat);
        mat.lightMap = prev.lightMap;
        mat.lightMapIntensity = prev.lightMapIntensity;
        mat.needsUpdate = true;
      }
    }
    applied = false;
  }

  return {
    meshes: targetMeshes,
    get vxgiVolume() { return vxgiVolume; },
    get lightMapper() { return mapper; },
    get texture() { return mapper ? mapper.texture : null; },
    get samples() { return mapper ? mapper.samples : 0; },
    get maxSamples() { return maxSamples; },
    get complete() { return mapper ? mapper.samples >= maxSamples : false; },
    get progress() { return mapper ? Math.min(1, mapper.samples / Math.max(1, maxSamples)) : 0; },
    get applied() { return applied; },

    prepare,

    /** Accumulates `count` GPU lightmap samples (safe to call once per frame for progressive baking). */
    step(count = LIGHTMAP_DEFAULTS.samplesPerFrame) {
      if (!prepared) prepare();
      if (mapper.samples >= maxSamples) return mapper.samples;
      const todo = Math.min(count, maxSamples - mapper.samples);
      mapper.update(todo);
      return mapper.samples;
    },

    /** Synchronously bakes `totalSamples` into the lightmap and applies it to target meshes. */
    bake(totalSamples = Math.min(32, maxSamples), { applyImmediately = true, intensity = lightMapIntensity } = {}) {
      if (!prepared) prepare();
      mapper.reset();
      if (vxgiVolume) {
        vxgiVolume.lightingNeedsUpdate = true;
        vxgiVolume.update(renderer, scene);
      }
      mapper.update(Math.min(256, Math.max(1, totalSamples)));
      if (applyImmediately) apply(intensity);
      return mapper.texture;
    },

    apply,
    clear,

    reset({ revoxelize = false } = {}) {
      if (vxgiVolume) {
        if (revoxelize) vxgiVolume.needsUpdate = true;
        vxgiVolume.lightingNeedsUpdate = true;
        vxgiVolume.update(renderer, scene);
      }
      if (mapper) mapper.reset();
    },

    dispose() {
      clear();
      if (mapper) { mapper.dispose(); mapper = null; }
      if (vxgiVolume) { vxgiVolume.dispose(); vxgiVolume = null; }
      prepared = false;
    },
  };
}
