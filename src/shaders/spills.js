// Procedural ground puddles / oil spills with zero extra textures:
// evaluates organic multi-blob puddles via uniforms + world-space noise, fills surface hollows/cracks
// first based on a ground height node, and outputs thin-film spectral iridescence + planar reflection mask.
import * as THREE from 'three/webgpu';
import { Fn, If, uniformArray, vec2, vec3, float, exp, smoothstep, cos, sin, fract, floor, time, mx_noise_float } from 'three/tsl';

export const SPILLS = {
  most: 8,
  blobs: { count: 4, main: 0.72, out: [0.45, 0.95], size: [0.3, 0.55] },
  edge: { cell: 0.9, bend: 0.22, fineCell: 0.22, fine: 0.07, stain: [0.14, 0.42], pool: [0.4, 0.8], soft: 0.12 },
  check: { rim: 8, most: 2 },
  stain: [0.34, 0.31, 0.3],
  pool: [0.022, 0.02, 0.019],
  rough: { stain: 0.5, pool: 0.16 },
  flat: 0.94,
  sky: 0.2,
  film: { amount: 0.08, turns: 2.2, view: 1.6, band: [0.0, 0.35, 0.8] },
};

function draws(seed) { let s = seed * 7919 + 17; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; }
function seedOf(id) { let n = 7; for (const ch of String(id)) n = (n * 31 + ch.charCodeAt(0)) % 9973; return n + 1; }

/**
 * Builds procedural spill/puddle uniforms and TSL shader evaluators from a list of markers:
 * `markers`: `Array<{ id: string, at: [x, y, z], scale: number, rot?: number }>`.
 * Returns null if `markers` is empty.
 */
export function createSpills(markers = [], configOverrides = null) {
  const S = configOverrides ? { ...SPILLS, ...configOverrides } : SPILLS;
  if (!markers || !markers.length) return null;

  const spills = markers.slice(0, S.most).map((m, idx) => {
    const id = m.id ?? `spill-${idx}`;
    const rnd = draws(seedOf(id));
    const x = m.at[0], y = m.at[1] ?? 0, z = m.at[2], radius = m.scale ?? 1.5;
    const blobs = [[x, z, radius * S.blobs.main]];
    for (let i = 1; i < S.blobs.count; i++) {
      const angle = rnd() * Math.PI * 2 - (m.rot || 0);
      const out = radius * (S.blobs.out[0] + rnd() * (S.blobs.out[1] - S.blobs.out[0]));
      blobs.push([x + Math.cos(angle) * out, z + Math.sin(angle) * out, radius * (S.blobs.size[0] + rnd() * (S.blobs.size[1] - S.blobs.size[0]))]);
    }
    return { id, at: [x, z], y, radius, blobs, drawn: true };
  });

  const list = spills.flatMap((sp) => sp.blobs.map(([x, z, r]) => new THREE.Vector4(x, z, 1 / (r * r), 1)));
  const blobs = uniformArray(list, 'vec4');
  const mid = spills.reduce((a, sp) => [a[0] + sp.at[0] / spills.length, a[1] + sp.at[1] / spills.length], [0, 0]);
  const reach = Math.max(...spills.map((sp) => Math.hypot(sp.at[0] - mid[0], sp.at[1] - mid[1]) + sp.radius * (1 + S.blobs.out[1] + S.blobs.size[1])));

  /** Evaluates `{ stain, pool, thin }` (0..1 each) at world XZ given a surface `height` node (0..1). */
  const field = (worldXZ, height = float(0.5)) => {
    const E = S.edge, F = S.film;
    const result = Fn(() => {
      const out = vec3(0, 0, 0).toVar();
      If(worldXZ.sub(vec2(mid[0], mid[1])).length().lessThan(reach), () => {
        const sum = float(0).toVar();
        for (let i = 0; i < list.length; i++) {
          const b = blobs.element(i), d = worldXZ.sub(b.xy);
          sum.addAssign(exp(d.dot(d).mul(b.z).negate()).mul(b.w));
        }
        const bent = sum
          .add(mx_noise_float(vec3(worldXZ.div(E.cell), 1.3)).mul(E.bend))
          .add(mx_noise_float(vec3(worldXZ.div(E.fineCell), 5.1)).mul(E.fine));
        const stain = smoothstep(E.stain[0], E.stain[1], bent);
        const depth = smoothstep(E.pool[0], E.pool[1], bent);
        const level = depth.mul(1 + E.soft * 2).sub(E.soft);
        const pool = smoothstep(height.sub(E.soft), height.add(E.soft), level).mul(stain);
        const thin = float(1).sub(smoothstep(F.band[1], F.band[2], level.sub(height))).mul(pool);
        out.assign(vec3(stain, pool, thin));
      });
      return out;
    })();
    return { stain: result.x, pool: result.y, thin: result.z };
  };

  /** Evaluates thin-film iridescent color from `thin` coverage and `facing` (N·V). */
  const film = (thin, facing) => {
    const F = S.film;
    const phase = thin.mul(F.turns).add(facing.mul(F.view)).mul(Math.PI * 2);
    return cos(vec3(0, 2.1, 4.2).add(phase)).mul(0.5).add(0.5).mul(thin).mul(F.amount);
  };

  /**
   * Procedural seamless 3×3 Voronoi concentric raindrop ripples (`vec2` tangent-space normal delta, 0 samplers).
   * Strictly gated by `amount`: returns `(0, 0)` when `amount <= 0.005` so dry / calm puddles stay glass-still.
   * Pass `sp.pool.mul(ctx.surface.rain)` so ripples only appear when rain is actively falling.
   */
  const ripples = (worldXZ, amount = float(0)) => Fn(() => {
    const out = vec2(0, 0).toVar();
    If(amount.greaterThan(0.005), () => {
      const cellSize = float(0.65);
      const grid = worldXZ.div(cellSize);
      const baseCell = floor(grid);
      const sum = vec2(0, 0).toVar();

      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cell = baseCell.add(vec2(ox, oz));
          const h1 = fract(sin(cell.x.mul(127.1).add(cell.y.mul(311.7))).mul(43758.5453));
          const h2 = fract(sin(cell.x.mul(269.5).add(cell.y.mul(183.3))).mul(43758.5453));
          const h3 = fract(sin(cell.x.mul(419.2).add(cell.y.mul(371.1))).mul(43758.5453));

          const dropPos = cell.add(vec2(h1, h2)).mul(cellSize);
          const delta = worldXZ.sub(dropPos);
          const dist = delta.length().max(1e-4);

          const age = fract(time.mul(0.85).add(h3));
          const radius = age.mul(cellSize.mul(0.85));
          const fade = float(1.0).sub(age).pow(1.6).mul(smoothstep(0.0, 0.06, age));
          const ringEnv = exp(dist.sub(radius).pow(2).mul(-190.0)).mul(fade);
          const wave = sin(dist.sub(radius).mul(46.0)).mul(ringEnv);
          sum.addAssign(delta.div(dist).mul(wave));
        }
      }
      out.assign(sum.mul(amount).mul(0.16));
    });
    return out;
  })();

  /** Optional open-ground check: hides any spill whose perimeter fails `isOpen(x, z)`. */
  function check(isOpen) {
    const K = S.check, skipped = [];
    let n = 0;
    spills.forEach((sp) => {
      let off = 0;
      for (const [x, z, r] of sp.blobs) {
        if (!isOpen(x, z)) off++;
        for (let i = 0; i < K.rim; i++) {
          const a = (i / K.rim) * Math.PI * 2;
          if (!isOpen(x + Math.cos(a) * r, z + Math.sin(a) * r)) off++;
        }
      }
      sp.drawn = off <= K.most;
      if (!sp.drawn) skipped.push(sp.id);
      for (let i = 0; i < sp.blobs.length; i++) list[n++].w = sp.drawn ? 1 : 0;
    });
    return skipped;
  }

  /** Returns active reflection spots formatted for `createReflection({ spots })`. */
  const spotReach = 1 + S.blobs.out[1] + S.blobs.size[1];
  const spots = () => spills.filter((sp) => sp.drawn).map((sp) => ({ at: sp.at, radius: sp.radius * spotReach }));

  return { spills, field, film, ripples, check, spots, reach: spotReach };
}
