// Unified spatial wind field for foliage, cloth, cables, clouds, and airborne dust.
// Travelling gust bands propagate downwind so everything reacts coherently across the scene.
import * as THREE from 'three/webgpu';
import { vec3, float, time, sin, dot, attribute } from 'three/tsl';
import { defaultContext, DEFAULT_WIND_DIRECTION } from './context.js';

export const WIND = {
  toward: [...DEFAULT_WIND_DIRECTION], // unit XZ direction
  gustEvery: 46, // metres between gust bands
  gustSpeed: 5.5, // metres per second downwind
  calm: 0.3, // baseline wind between gusts (0..1)
  ripple: 0.37, // secondary wave frequency ratio
};

export const windUniforms = defaultContext.wind;

/**
 * Updates the wind direction, strength, and/or gust multiplier on a lighting context.
 * Accepts:
 * - `toward`: `[x, z]` array or `{ x, z }` / `{ x, y }` vector
 * - `direction`: angle in degrees (`0` = +X, `90` = +Z) OR `[x, z]` / vector
 * - `angle`: angle in radians
 * - `strength`: wind strength (`>= 0`, typically `0..1`, storm up to `1.5+`)
 * - `gust`: live gust multiplier (`>= 0`, default `1`)
 */
export function setWind({ toward = null, direction = null, angle = null, strength = null, gust = null, context: ctx = defaultContext } = {}) {
  let dx = null, dz = null;
  const vec = toward ?? (typeof direction === 'object' && direction !== null ? direction : null);
  if (Array.isArray(vec) && vec.length >= 2) {
    dx = vec[0];
    dz = vec[1];
  } else if (vec && typeof vec === 'object') {
    dx = vec.x;
    dz = vec.z !== undefined ? vec.z : vec.y;
  } else if (typeof direction === 'number' && Number.isFinite(direction)) {
    const rad = direction * (Math.PI / 180);
    dx = Math.cos(rad);
    dz = Math.sin(rad);
  } else if (typeof angle === 'number' && Number.isFinite(angle)) {
    dx = Math.cos(angle);
    dz = Math.sin(angle);
  }
  if (dx !== null && dz !== null && Number.isFinite(dx) && Number.isFinite(dz)) {
    const len = Math.hypot(dx, dz) || 1;
    ctx.wind.toward.value.set(dx / len, dz / len);
  }
  if (strength !== null && Number.isFinite(strength)) ctx.wind.strength.value = Math.max(0, strength);
  if (gust !== null && Number.isFinite(gust) && ctx.wind.gust) ctx.wind.gust.value = Math.max(0, gust);
}

/** World-space horizontal wind direction node (x, 0, z). */
export const windDirection = (ctx = defaultContext) => vec3(ctx.wind.toward.x, 0, ctx.wind.toward.y);

/** Travelling gust intensity at world XZ position (`calm`..1, scaled by `wind.strength` and `wind.gust`). */
export function gustAt(xz, config = WIND, ctx = defaultContext) {
  const along = dot(xz, ctx.wind.toward);
  const a = along.div(config.gustEvery).sub(time.mul(config.gustSpeed / config.gustEvery)).mul(6.2832);
  const wave = sin(a).mul(0.5).add(0.5).mul(sin(a.mul(config.ripple).add(1.7)).mul(0.25).add(0.75));
  const base = float(config.calm).add(wave.mul(1 - config.calm)).mul(ctx.wind.strength);
  return ctx.wind.gust ? base.mul(ctx.wind.gust) : base;
}

/** World-space downwind displacement vector node (`amount` metres at peak gust). */
export function windPush(xz, amount, config = WIND, ctx = defaultContext) {
  return windDirection(ctx).mul(gustAt(xz, config, ctx).mul(amount));
}

/**
 * Attaches per-instance world XZ origin (`windOrigin`) and Y-rotation cos/sin (`windTurn`) attributes
 * so instanced geometry shaders can sample the world wind field in local space.
 * `places`: `[{ at: [x, y, z], rot }]`.
 */
export function setInstanceWind(geometry, places) {
  const origin = new Float32Array(places.length * 2);
  const turn = new Float32Array(places.length * 2);
  places.forEach((p, i) => {
    origin[i * 2] = p.at[0];
    origin[i * 2 + 1] = p.at[2];
    turn[i * 2] = Math.cos(p.rot || 0);
    turn[i * 2 + 1] = Math.sin(p.rot || 0);
  });
  geometry.setAttribute('windOrigin', new THREE.InstancedBufferAttribute(origin, 2));
  geometry.setAttribute('windTurn', new THREE.InstancedBufferAttribute(turn, 2));
  return geometry;
}

/** Per-instance world XZ position attribute node for `gustAt`. */
export const instanceXZ = () => attribute('windOrigin', 'vec2');

/** Rotates a world-space displacement into the instance's local frame (inverse Y rotation). */
export function toInstance(world) {
  const t = attribute('windTurn', 'vec2'); // cos, sin
  return vec3(world.x.mul(t.x).sub(world.z.mul(t.y)), world.y, world.x.mul(t.y).add(world.z.mul(t.x)));
}
