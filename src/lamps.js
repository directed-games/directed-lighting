// Fixed pools of dynamic PointLights that smoothly fade between the nearest active light sources
// each frame — adding or removing lights at runtime triggers shader recompiles, so pools are fixed.
import * as THREE from 'three/webgpu';
import { defaultContext } from './context.js';

export const LAMP_LIGHTS = {
  pick: 1.5, // strength weighting against distance when choosing nearest sources
  fade: 0.6, // seconds to fade off an evicted source or onto a newly claimed source
  emissive: { strength: 0.4, reach: [4, 14], cell: 3, out: 0.5 },
};

/**
 * Allocates fixed PointLight pools in `scene` before materials are compiled so they can be included
 * in TSL `lights([...])` light sets.
 * `caps`: object mapping pool names to light counts, e.g. `{ dynamic: 6, baked: 4 }`.
 */
export function createLampPools(scene, caps = { dynamic: 4, baked: 4 }) {
  const out = {};
  for (const [name, count] of Object.entries(caps)) {
    out[name] = Array.from({ length: count || 0 }, () => {
      const l = new THREE.PointLight(0xffffff, 0, 1, 2);
      l.castShadow = false;
      scene.add(l);
      return l;
    });
  }
  return out;
}

/**
 * Spatial clustering helper that scans emissive triangles from static meshes and outputs
 * `{ at, colour, strength, reach }` light sources.
 * `resolveEmissive(material)` should return `{ colour, glow }` or null.
 */
export function extractEmissiveSources(meshes, resolveEmissive, options = LAMP_LIGHTS.emissive) {
  const L = { ...LAMP_LIGHTS.emissive, ...options };
  const cells = new Map();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3(), mid = new THREE.Vector3();

  for (const o of meshes) {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) continue;
    const e = resolveEmissive(o.material, o);
    if (!e || !e.glow) continue;
    o.updateWorldMatrix(true, false);
    const p = o.geometry.attributes.position, idx = o.geometry.index, count = idx ? idx.count : p.count;
    const colour = e.colour && e.colour.isColor ? e.colour : new THREE.Color(e.colour);
    const matKey = (o.material && o.material.name) || o.uuid;
    for (let i = 0; i < count; i += 3) {
      const [i0, i1, i2] = idx ? [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)] : [i, i + 1, i + 2];
      a.fromBufferAttribute(p, i0).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(p, i1).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(p, i2).applyMatrix4(o.matrixWorld);
      n.subVectors(b, a).cross(mid.subVectors(c, a));
      const area = n.length() / 2;
      if (area <= 0) continue;
      mid.copy(a).add(b).add(c).divideScalar(3);
      const key = `${Math.floor(mid.x / L.cell)},${Math.floor(mid.y / L.cell)},${Math.floor(mid.z / L.cell)},${matKey}`;
      if (!cells.has(key)) cells.set(key, { at: new THREE.Vector3(), normal: new THREE.Vector3(), power: 0, colour });
      const cell = cells.get(key), w = e.glow * area;
      cell.at.addScaledVector(mid, w);
      cell.normal.addScaledVector(n.normalize(), w);
      cell.power += w;
    }
  }

  return [...cells.values()].map((cell) => {
    cell.at.divideScalar(cell.power).addScaledVector(cell.normal.normalize(), L.out);
    const strength = cell.power * L.strength;
    return {
      at: cell.at,
      colour: cell.colour,
      strength,
      reach: THREE.MathUtils.clamp(Math.sqrt(strength / 0.03), L.reach[0], L.reach[1]),
    };
  });
}

/**
 * Manages one or more fixed light pools, assigning lights to the highest-priority sources near `camera`
 * with smoothstep fade-out/fade-in so moving through a scene never causes popping.
 *
 * `pools`: `{ [poolName]: THREE.PointLight[] }`
 * `sources`: `{ [poolName]: Array<{ at: THREE.Vector3, colour: THREE.Color, strength: number, reach: number, gain?: () => number }> }`
 */
export function createLampPoolController({ pools, sources, config = LAMP_LIGHTS, context: ctx = defaultContext } = {}) {
  const C = { ...LAMP_LIGHTS, ...config };
  const names = Object.keys(pools);
  const sets = names.map((name) => [pools[name] || [], sources[name] || []]);
  const gainOf = (s) => (s.gain ? s.gain() : 1);
  const score = (s, from) => {
    const g = gainOf(s);
    return g > 0 ? s.at.distanceTo(from) / Math.pow(Math.max(1e-6, s.strength * g), 1 / C.pick / 2) : Infinity;
  };
  const slots = sets.map(([pool]) => pool.map(() => ({ source: null, w: 0 })));

  return {
    sources: Object.fromEntries(names.map((name, i) => [name, sets[i][1].length])),
    /** Updates all pools for the current camera position and delta time (seconds). */
    update(camera, dt = 1 / 60, shareOverride = null) {
      const share = shareOverride != null ? shareOverride : ctx.bakedLight.lamps.value;
      const step = C.fade > 0 ? Math.min(1, dt / C.fade) : 1;
      sets.forEach(([pool, list], p) => {
        if (!pool.length) return;
        const wanted = new Set(
          list
            .map((s) => [score(s, camera.position), s])
            .filter((x) => x[0] < Infinity)
            .sort((x, y) => x[0] - y[0])
            .slice(0, pool.length)
            .map((x) => x[1]),
        );
        const held = new Set(slots[p].map((slot) => slot.source));
        for (const slot of slots[p]) {
          if (slot.source && !wanted.has(slot.source)) {
            slot.w -= step;
            if (slot.w <= 0) { slot.source = null; slot.w = 0; }
          } else if (slot.source) {
            slot.w = Math.min(1, slot.w + step);
          }
        }
        for (const s of wanted) {
          if (held.has(s)) continue;
          const free = slots[p].find((slot) => !slot.source);
          if (free) { free.source = s; free.w = 0; }
        }
        pool.forEach((light, i) => {
          const { source: s, w } = slots[p][i];
          if (!s) { light.intensity = 0; return; }
          light.position.copy(s.at);
          light.color.copy(s.colour);
          light.distance = s.reach;
          light.intensity = s.strength * gainOf(s) * share * w * w * (3 - 2 * w);
        });
      });
    },
  };
}
