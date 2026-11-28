// External HDR / EXR environment loader + spatial interior/exterior lighting volumes.
import * as THREE from 'three/webgpu';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';

/**
 * Loads an equirectangular `.hdr`, `.exr`, or standard image environment map and prefilters it
 * through `PMREMGenerator` for WebGPU PBR IBL.
 * Returns `{ texture, source, dispose() }`.
 */
export async function loadEnvironment(renderer, url, { format = null } = {}) {
  const ext = (format || url.split('?')[0].split('.').pop() || '').toLowerCase();
  let source;
  if (ext === 'exr') {
    source = await new EXRLoader().loadAsync(url);
  } else if (ext === 'hdr' || ext === 'rgbe') {
    source = await new HDRLoader().loadAsync(url);
  } else {
    source = await new THREE.TextureLoader().loadAsync(url);
    source.colorSpace = THREE.SRGBColorSpace;
  }
  source.mapping = THREE.EquirectangularReflectionMapping;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromEquirectangular(source);
  pmrem.dispose();

  return {
    texture: target.texture,
    source,
    dispose() {
      target.dispose();
      source.dispose();
    },
  };
}

/**
 * Spatial lighting volumes (AABB or sphere) with smooth edge falloff for interior/exterior transitions
 * (e.g. stepping from desert sun into a dim hangar, cave, or neon corridor).
 *
 * Each zone:
 * `{ id, box?: [minX,minY,minZ, maxX,maxY,maxZ], sphere?: [x,y,z, radius], fade?: number, priority?: number,
 *    exposure?: number, fogDensityScale?: number, ambientScale?: number, envIntensity?: number, grade?: string }`
 */
export function createLightingVolumes({
  zones = [],
  defaults = {
    exposure: 1,
    fogDensityScale: 1,
    ambientScale: 1,
    envIntensity: 1,
    grade: null,
  },
} = {}) {
  const sorted = [...zones].sort((a, b) => (a.priority || 0) - (b.priority || 0));

  function weightOf(zone, pos) {
    const fade = Math.max(1e-4, zone.fade ?? 2.0);
    let outsideDist = 0;
    if (zone.box) {
      const [x0, y0, z0, x1, y1, z1] = zone.box;
      const dx = Math.max(x0 - pos.x, 0, pos.x - x1);
      const dy = Math.max(y0 - pos.y, 0, pos.y - y1);
      const dz = Math.max(z0 - pos.z, 0, pos.z - z1);
      outsideDist = Math.hypot(dx, dy, dz);
    } else if (zone.sphere) {
      const [cx, cy, cz, r] = zone.sphere;
      outsideDist = Math.max(0, Math.hypot(pos.x - cx, pos.y - cy, pos.z - cz) - r);
    } else {
      return 0;
    }
    if (outsideDist >= fade) return 0;
    const t = 1 - outsideDist / fade;
    return t * t * (3 - 2 * t);
  }

  /** Evaluates blended lighting parameters at world `position` (THREE.Vector3 or `{x,y,z}`). */
  function sample(position) {
    const out = { ...defaults, active: [] };
    for (const z of sorted) {
      const w = weightOf(z, position);
      if (w <= 0) continue;
      out.active.push({ id: z.id, weight: w });
      if (z.exposure != null) out.exposure += (z.exposure - out.exposure) * w;
      if (z.fogDensityScale != null) out.fogDensityScale += (z.fogDensityScale - out.fogDensityScale) * w;
      if (z.ambientScale != null) out.ambientScale += (z.ambientScale - out.ambientScale) * w;
      if (z.envIntensity != null) out.envIntensity += (z.envIntensity - out.envIntensity) * w;
      if (z.grade != null && w >= 0.5) out.grade = z.grade;
    }
    return out;
  }

  return {
    zones: sorted,
    add(zone) {
      sorted.push(zone);
      sorted.sort((a, b) => (a.priority || 0) - (b.priority || 0));
    },
    remove(id) {
      const idx = sorted.findIndex((z) => z.id === id);
      if (idx >= 0) sorted.splice(idx, 1);
    },
    sample,
  };
}
