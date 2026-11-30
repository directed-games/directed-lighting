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

const LIVE_GRADE_SCALARS = ['temperature', 'tint', 'contrast', 'saturation', 'vibrance', 'lift', 'gamma', 'gain'];
const _cA = new THREE.Color();
const _cB = new THREE.Color();

function evalFalloff(t, mode) {
  if (mode === 'linear') return t;
  if (mode === 'exponential') return t * t * t;
  return t * t * (3 - 2 * t); // smoothstep default
}

/**
 * HDRP / UE5-style Spatial Lighting Volume Framework (global baselines + priority-sorted local
 * AABB / Box3 / Sphere volumes with smoothstep, linear, or exponential edge falloff and animatable
 * master blend weights).
 *
 * Each zone:
 * `{ id, isGlobal?: boolean, box?: [minX,minY,minZ,maxX,maxY,maxZ] | Box3, sphere?: [x,y,z,r] | Sphere,
 *    fade?: number, blendDistance?: number, falloffMode?: 'smoothstep'|'linear'|'exponential',
 *    priority?: number, weight?: number, enabled?: boolean,
 *    exposure?: number, fogDensityScale?: number, ambientScale?: number, envIntensity?: number,
 *    bloomGain?: number, grade?: string, liveGrade?: Partial<LiveGradeParams> }`
 */
export function createLightingVolumes({
  zones = [],
  defaults = {
    exposure: 1,
    fogDensityScale: 1,
    ambientScale: 1,
    envIntensity: 1,
    bloomGain: 1,
    grade: null,
  },
} = {}) {
  const baseDefaults = {
    exposure: 1,
    fogDensityScale: 1,
    ambientScale: 1,
    envIntensity: 1,
    bloomGain: 1,
    indirectIntensity: 1,
    indirectTint: '#ffffff',
    grade: null,
    ...defaults,
  };
  const sortZones = (arr) => arr.sort((a, b) => {
    // Global baselines always evaluate before local volumes of equal priority
    const ga = a.isGlobal ? 0 : 1;
    const gb = b.isGlobal ? 0 : 1;
    if (ga !== gb) return ga - gb;
    return (a.priority || 0) - (b.priority || 0);
  });
  const sorted = sortZones([...zones]);

  function weightOf(zone, pos) {
    if (zone.enabled === false) return 0;
    const master = Math.max(0, Math.min(1, zone.weight ?? 1));
    if (master <= 0) return 0;
    if (zone.isGlobal) return master;

    const fade = Math.max(1e-4, zone.blendDistance ?? zone.fade ?? 2.0);
    let outsideDist = 0;
    if (zone.box) {
      let x0, y0, z0, x1, y1, z1;
      if (zone.box.isBox3) {
        ({ x: x0, y: y0, z: z0 } = zone.box.min);
        ({ x: x1, y: y1, z: z1 } = zone.box.max);
      } else {
        [x0, y0, z0, x1, y1, z1] = zone.box;
      }
      const dx = Math.max(x0 - pos.x, 0, pos.x - x1);
      const dy = Math.max(y0 - pos.y, 0, pos.y - y1);
      const dz = Math.max(z0 - pos.z, 0, pos.z - z1);
      outsideDist = Math.hypot(dx, dy, dz);
    } else if (zone.sphere) {
      let cx, cy, cz, r;
      if (zone.sphere.isSphere) {
        ({ x: cx, y: cy, z: cz } = zone.sphere.center);
        r = zone.sphere.radius;
      } else {
        [cx, cy, cz, r] = zone.sphere;
      }
      outsideDist = Math.max(0, Math.hypot(pos.x - cx, pos.y - cy, pos.z - cz) - r);
    } else {
      return 0;
    }
    if (outsideDist >= fade) return 0;
    const t = 1 - outsideDist / fade;
    return evalFalloff(t, zone.falloffMode) * master;
  }

  /** Evaluates blended lighting parameters at world `position` (THREE.Vector3 or `{x,y,z}`). */
  function sample(position, targetStack = null) {
    const out = targetStack || {};
    Object.assign(out, baseDefaults);
    out.liveGrade = baseDefaults.liveGrade ? { ...baseDefaults.liveGrade } : null;
    out.active = [];

    for (const z of sorted) {
      const w = weightOf(z, position);
      if (w <= 0) continue;
      out.active.push({ id: z.id, weight: w });
      if (z.exposure != null) out.exposure += (z.exposure - out.exposure) * w;
      if (z.fogDensityScale != null) out.fogDensityScale += (z.fogDensityScale - out.fogDensityScale) * w;
      if (z.ambientScale != null) out.ambientScale += (z.ambientScale - out.ambientScale) * w;
      if (z.envIntensity != null) out.envIntensity += (z.envIntensity - out.envIntensity) * w;
      if (z.bloomGain != null) out.bloomGain += (z.bloomGain - out.bloomGain) * w;
      if (z.indirectIntensity != null) out.indirectIntensity += (z.indirectIntensity - out.indirectIntensity) * w;
      if (z.indirectTint != null) {
        _cA.set(out.indirectTint ?? '#ffffff');
        _cB.set(z.indirectTint);
        _cA.lerp(_cB, w);
        out.indirectTint = `#${_cA.getHexString()}`;
      }
      if (z.grade != null && w >= 0.5) out.grade = z.grade;

      if (z.liveGrade && typeof z.liveGrade === 'object') {
        if (!out.liveGrade) out.liveGrade = {};
        for (const k of LIVE_GRADE_SCALARS) {
          if (typeof z.liveGrade[k] === 'number') {
            const cur = out.liveGrade[k] ?? (k === 'contrast' || k === 'saturation' || k === 'gamma' || k === 'gain' ? 1 : 0);
            out.liveGrade[k] = cur + (z.liveGrade[k] - cur) * w;
          }
        }
        for (const ck of ['shadowsTint', 'highlightsTint']) {
          if (z.liveGrade[ck] != null) {
            _cA.set(out.liveGrade[ck] ?? '#ffffff');
            _cB.set(z.liveGrade[ck]);
            _cA.lerp(_cB, w);
            out.liveGrade[ck] = `#${_cA.getHexString()}`;
          }
        }
      }
    }
    return out;
  }

  return {
    zones: sorted,
    add(zone) {
      sorted.push(zone);
      sortZones(sorted);
    },
    remove(id) {
      const idx = sorted.findIndex((z) => z.id === id);
      if (idx >= 0) sorted.splice(idx, 1);
    },
    setWeight(id, weight) {
      const z = sorted.find((item) => item.id === id);
      if (z) z.weight = Math.max(0, Math.min(1, weight));
    },
    setEnabled(id, on) {
      const z = sorted.find((item) => item.id === id);
      if (z) z.enabled = !!on;
    },
    sample,
  };
}
