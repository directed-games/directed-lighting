// Reusable TSL PBR surface primitives:
// - Seamless multi-channel variation noise texture (`makeVariationTexture`)
// - Mikkelsen real-time hex-tiling (`hexTiles`, `hexRead`, `hexNormal`)
// - Quilez 2-offset tiling break (`tilingBreakRead`)
// - Derivative-based Parallax Occlusion Mapping without mesh tangents (`tangentView`, `parallaxOcclusion`)
// - Mikkelsen surface-gradient bump mapping (`bumpOn`)
// - Compressed Texture2DArray stacking (`stackCompressedTextures`) to stay under WebGPU's 16-sampler limit
// - Hot-core emissive material (`createEmissiveMaterial`)
// - Full height-blended dual-PBR layered surface material (`createLayeredSurfaceMaterial`)
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, uv, texture, vec2, vec3, vec4, float, int, mix, smoothstep, clamp, max, min, dot, cross,
  normalize, inverseSqrt, dFdx, dFdy, positionView, positionWorld, normalView, normalWorld,
  vertexColor, normalMap, sin, cos, sign, step, faceDirection, exp2, pow,
} from 'three/tsl';
import { defaultContext } from '../context.js';
import { applyBakedLight } from './baked.js';

export const SURFACE = {
  repeat: 2.0,
  variationSpan: 37,
  variationTone: 0.12,
  variationMix: 0.55,
  parallaxDepth: 0.045,
  grimeHeight: 1.3,
  grime: [0.6, 0.47, 0.34],
  grimeAmount: 0.4,
  dust: [0.8, 0.64, 0.47],
  dustAmount: 0.55,
  normalScale: 1.25,
};

export const HEX_TILING = { rate: 0.55, contrast: 5, turn: 1 };
export const LAMP_NIGHT = { sun: [0.08, 0.35], lens: 0.35 };

/** Two values in [0, 1) from a 2D lattice point (D. Hoskins' sine-free hash, MIT). */
export function hash22(p) {
  const p3 = vec3(p.x, p.y, p.x).mul(vec3(0.1031, 0.103, 0.0973)).fract().toVar();
  const q = p3.add(dot(p3, p3.yzx.add(33.33)));
  return q.xx.add(q.yz).mul(q.zy).fract();
}

/**
 * Mikkelsen real-time hex-tiling (JCGT 11(2), 2022): returns three randomly offset & rotated
 * hexagonal tile reads with analytic screen gradients and blend weights.
 */
export function hexTiles(coords, gx, gy, config = HEX_TILING, { context: ctx = defaultContext } = {}) {
  const H = { ...HEX_TILING, ...config };
  const st = coords.mul(H.rate * 2 * Math.sqrt(3));
  const skew = vec2(st.x.sub(st.y.mul(0.57735027)), st.y.mul(1.15470054));
  const base = skew.floor(), f = skew.fract(), z = float(1).sub(f.x).sub(f.y);
  const s = step(float(0), z.negate()), s2 = s.mul(2).sub(1), t = float(1).sub(s);
  const w = [z.negate().mul(s2), s.sub(f.y.mul(s2)), s.sub(f.x.mul(s2))].map((x) => x.max(0).pow(H.contrast));
  const sum = w[0].add(w[1]).add(w[2]).max(1e-6);
  return [base.add(vec2(s, s)), base.add(vec2(s, t)), base.add(vec2(t, s))].map((vertex, i) => {
    const h = hash22(vertex), a = h.x.mul(Math.PI * 2 * H.turn), c = cos(a), n = sin(a);
    const turn = (p) => vec2(p.x.mul(c).sub(p.y.mul(n)), p.x.mul(n).add(p.y.mul(c)));
    return {
      at: turn(coords).add(hash22(vertex.add(17.31))),
      gx: turn(gx).mul(ctx.mip.scale),
      gy: turn(gy).mul(ctx.mip.scale),
      c,
      s: n,
      w: w[i].div(sum),
    };
  });
}

/** Samples a color or ORM map through `hexTiles` output. */
export const hexRead = (map, tiles) =>
  tiles.reduce((sum, t) => sum.add(texture(map, t.at).grad(t.gx, t.gy).mul(t.w)), vec4(0, 0, 0, 0));

/** Samples a tangent-space normal map through `hexTiles`, rotating each tile back into surface space (-1..1). */
export const hexNormal = (map, tiles) =>
  tiles.reduce((sum, t) => {
    const n = texture(map, t.at).grad(t.gx, t.gy).xyz.mul(2).sub(1);
    return sum.add(vec3(n.x.mul(t.c).add(n.y.mul(t.s)), n.y.mul(t.c).sub(n.x.mul(t.s)), n.z).mul(t.w));
  }, vec3(0, 0, 0));

/** Perturbs a view-space normal `n` by a scalar height field `h` using screen-space derivatives (Mikkelsen 2010). */
export function bumpOn(n, h) {
  const dx = dFdx(positionView), dy = dFdy(positionView), r1 = cross(dy, n), r2 = cross(n, dx);
  const det = dot(dx, r1).mul(faceDirection);
  const grad = sign(det).mul(dFdx(h).mul(r1).add(dFdy(h).mul(r2)));
  return det.abs().mul(n).sub(grad).normalize();
}

/** Builds a seamless 3-channel tiling value-noise DataTexture for macro tone/blend variation. */
export function makeVariationTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const rand = (x, y, s) => {
    const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
    return n - Math.floor(n);
  };
  const noise = (x, y, period, s) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const w = (t) => t * t * (3 - 2 * t), m = (v) => ((v % period) + period) % period;
    const a = rand(m(xi), m(yi), s), b = rand(m(xi + 1), m(yi), s);
    const c = rand(m(xi), m(yi + 1), s), d = rand(m(xi + 1), m(yi + 1), s);
    return a + (b - a) * w(fx) + (c - a) * w(fy) + (a - b - c + d) * w(fx) * w(fy);
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    for (let c = 0; c < 3; c++) {
      let v = 0, amp = 0.5, total = 0;
      for (let o = 0; o < 4; o++) {
        const p = 4 << o;
        v += noise(x / size * p, y / size * p, p, c * 13 + o) * amp;
        total += amp;
        amp *= 0.5;
      }
      data[i + c] = Math.max(0, Math.min(255, (v / total) * 255));
    }
    data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Computes view direction in tangent space from screen derivatives (no vertex tangent attribute needed). */
/**
 * A map source is a texture, or a function `(uv) => textureNode` that reads one (for example one layer
 * of an array texture). The read helpers below accept either, and chain `.grad()` / `.level()` /
 * `.bias()` on what it returns.
 */
const sampleOf = (map) => (typeof map === 'function' ? map : (at) => texture(map, at));

export const tangentView = Fn(([coords]) => {
  const dp1 = dFdx(positionView), dp2 = dFdy(positionView), d1 = dFdx(coords), d2 = dFdy(coords);
  const n = normalView.normalize();
  const dp2perp = cross(dp2, n), dp1perp = cross(n, dp1);
  const t = dp2perp.mul(d1.x).add(dp1perp.mul(d2.x)), b = dp2perp.mul(d1.y).add(dp1perp.mul(d2.y));
  const inv = inverseSqrt(max(dot(t, t), dot(b, b)).max(1e-12));
  const v = positionView.negate().normalize();
  return vec3(dot(v, t.mul(inv)), dot(v, b.mul(inv)), dot(v, n));
});

/**
 * Unrolled Parallax Occlusion Mapping reading height from the alpha channel of `heightTexture` (e.g. ORMH).
 * Uses explicit `.level(1)` reads to avoid derivative seams at grazing silhouettes.
 */
export function parallaxOcclusion(heightTexture, coords, depthUV, steps, strength) {
  const v = tangentView(coords);
  const shift = v.xy.div(v.z.max(0.25)).mul(depthUV).mul(strength);
  let at = coords, hit = float(0);
  for (let i = 0; i < steps; i++) {
    const layer = (i + 0.5) / steps;
    const depth = float(1).sub(sampleOf(heightTexture)(at).level(1).a);
    const under = depth.lessThan(layer).toFloat();
    hit = max(hit, under);
    at = mix(coords.sub(shift.mul((i + 1) / steps)), at, hit);
  }
  return at;
}

/**
 * Creates a Quilez 2-offset stochastic texture reader driven by a blurred mip of `variation`.
 * Eliminates visible tiling without the 3x cost of hex-tiling.
 */
export function tilingBreakRead(uvNode, gx, gy, variation, { cellScale = 14, worldYFactor = 0.007 } = {}) {
  const k = texture(variation, uvNode.div(cellScale).add(positionWorld.y.mul(worldYFactor))).level(3).g.mul(5);
  const cell = k.floor(), f = smoothstep(0.2, 0.8, k.fract());
  const offA = sin(vec2(3, 7).mul(cell)), offB = sin(vec2(3, 7).mul(cell.add(1)));
  return (map) => {
    const read = sampleOf(map);
    return mix(read(uvNode.add(offA)).grad(gx, gy), read(uvNode.add(offB)).grad(gx, gy), f);
  };
}

/**
 * Packs an array of matching compressed textures (same format, type, mip chain, dimensions) into a single
 * `THREE.CompressedArrayTexture` so shaders can sample many PBR material sets with only 1 sampler per channel.
 * Returns null if the textures are incompatible.
 */
export function stackCompressedTextures(textures, name = 'stacked-array') {
  if (!textures || !textures.length) return null;
  const a = textures[0];
  const levels = a && a.mipmaps ? a.mipmaps.length : 0;
  const alike = (p) =>
    p && p.isCompressedTexture && p.format === a.format && p.type === a.type && p.mipmaps && p.mipmaps.length === levels
    && p.mipmaps.every((m, i) => m.width === a.mipmaps[i].width && m.height === a.mipmaps[i].height && m.data.byteLength === a.mipmaps[i].data.byteLength);
  if (!a || !a.isCompressedTexture || !levels || !textures.every(alike)) return null;

  const mipmaps = a.mipmaps.map((m, level) => {
    const bytes = m.data.byteLength;
    const data = new Uint8Array(bytes * textures.length);
    textures.forEach((p, i) => {
      const d = p.mipmaps[level].data;
      data.set(new Uint8Array(d.buffer, d.byteOffset, bytes), i * bytes);
    });
    return { data, width: m.width, height: m.height };
  });
  const t = new THREE.CompressedArrayTexture(mipmaps, a.mipmaps[0].width, a.mipmaps[0].height, textures.length, a.format, a.type);
  t.name = name;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = a.minFilter;
  t.magFilter = a.magFilter;
  t.generateMipmaps = false;
  t.colorSpace = a.colorSpace;
  t.anisotropy = a.anisotropy;
  t.premultiplyAlpha = a.premultiplyAlpha;
  t.needsUpdate = true;
  return t;
}

/** Pixel data of an uncompressed texture: its typed array, or a 2D read-back of a canvas or image. */
function pixelsOf(t) {
  const img = t && t.image;
  if (!img || !img.width || !img.height) return null;
  if (img.data && img.data.length) return img.data;
  try {
    if (typeof img.getContext === 'function') {
      const c2d = img.getContext('2d');
      return c2d ? c2d.getImageData(0, 0, img.width, img.height).data : null;
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      const c2d = new OffscreenCanvas(img.width, img.height).getContext('2d');
      c2d.drawImage(img, 0, 0);
      const { data } = c2d.getImageData(0, 0, img.width, img.height);
      // A 2D canvas keeps premultiplied 8-bit colour, so this read-back has lost RGB precision
      // wherever alpha is below 255 (ORMH maps keep height in alpha). Only an opaque image survives.
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return null;
      return data;
    }
  } catch {
    // A tainted or unreadable source cannot be stacked; the caller keeps the separate textures.
  }
  return null;
}

/**
 * Packs matching uncompressed 2D textures (data, canvas or opaque image) into one
 * `THREE.DataArrayTexture`, so a shader reads all of them through a single sampler with
 * `texture(array, uv).depth(layer)`. Layer `i` is `textures[i]`. The array is a copy taken now: a
 * later change to a source does not reach it.
 *
 * Returns null, leaving the caller on separate textures, unless the array would sample exactly as
 * the originals do. That needs the same size, format, type, colour space, flipY, wrapping, filters,
 * mip generation and premultiply on every texture, readable pixels (an image not yet loaded, or one
 * with any alpha below 255, cannot be read back faithfully), no hand-built mip chain, and plain 2D
 * sources. For compressed textures use `stackCompressedTextures`.
 *
 * Mipmaps: three r187's WebGPU backend generates the chain per array layer
 * (`WebGPUTexturePassUtils.generateMipmaps` loops `depthOrArrayLayers`), so `generateMipmaps` is
 * carried over from the first texture and the helper builds no mip data itself.
 */
export function stackTextures(textures, name = 'stacked-array') {
  if (!textures || !textures.length) return null;
  const a = textures[0];
  const SAME = ['format', 'type', 'colorSpace', 'flipY', 'wrapS', 'wrapT', 'minFilter', 'magFilter', 'generateMipmaps', 'premultiplyAlpha'];
  const plain2D = (t) => t && t.isTexture && !t.isCompressedTexture && !t.isData3DTexture && !t.isDataArrayTexture
    && !t.isCubeTexture && !(t.mipmaps && t.mipmaps.length) && !(t.image && t.image.depth > 1);
  if (!plain2D(a)) return null;
  const first = pixelsOf(a);
  if (!first) return null;
  const { width, height } = a.image;
  const layers = [first];
  for (let i = 1; i < textures.length; i++) {
    const t = textures[i];
    if (!plain2D(t) || !t.image) return null;
    if (t.image.width !== width || t.image.height !== height) return null;
    if (SAME.some((key) => t[key] !== a[key])) return null;
    const data = pixelsOf(t);
    if (!data || data.length !== first.length || data.constructor !== first.constructor) return null;
    layers.push(data);
  }
  const data = new first.constructor(first.length * layers.length);
  layers.forEach((layer, i) => data.set(layer, i * first.length));

  const t = new THREE.DataArrayTexture(data, width, height, layers.length);
  t.name = name;
  t.format = a.format;
  t.type = a.type;
  t.colorSpace = a.colorSpace;
  t.flipY = a.flipY;
  t.wrapS = a.wrapS;
  t.wrapT = a.wrapT;
  t.minFilter = a.minFilter;
  t.magFilter = a.magFilter;
  t.anisotropy = a.anisotropy;
  t.generateMipmaps = a.generateMipmaps;
  t.premultiplyAlpha = a.premultiplyAlpha;
  t.needsUpdate = true;
  return t;
}

// Arrays stacked from a pair of layer textures, shared by every material built from the same pair
// and disposed when the last of those materials is. Keyed on the first texture, then the second.
const stackedPairs = new WeakMap();

/** Returns the shared `{ array, refs }` entry for stacking `a` over `b`, or null if they cannot stack. */
function acquireStackedPair(a, b, name) {
  if (!a || !b || a === b || !a.isTexture || !b.isTexture) return null;
  // `stackCompressedTextures` copies colour space and wrapping from the first texture without comparing.
  if (a.colorSpace !== b.colorSpace || a.wrapS !== b.wrapS || a.wrapT !== b.wrapT) return null;
  let byB = stackedPairs.get(a);
  let entry = byB && byB.get(b);
  if (!entry) {
    const array = a.isCompressedTexture ? stackCompressedTextures([a, b], name) : stackTextures([a, b], name);
    if (!array) return null;
    entry = { array, refs: 0 };
    if (!byB) stackedPairs.set(a, (byB = new WeakMap()));
    byB.set(b, entry);
  }
  entry.refs++;
  return entry;
}

function releaseStackedPair(a, b, entry) {
  if (--entry.refs > 0) return;
  entry.array.dispose();
  const byB = stackedPairs.get(a);
  if (byB && byB.get(b) === entry) byB.delete(b);
}

/**
 * Hot-core emissive PBR material (white-hot center facing camera, saturated color at grazing rim).
 * Scales with `context.surface.neon` and optionally switches off in daylight when `nightOnly: true`.
 */
export function createEmissiveMaterial({
  name = 'emissive',
  colour = '#ff70c8',
  glow = 5.0,
  roughness = 0.4,
  metalness = 0,
  nightOnly = false,
  nightConfig = LAMP_NIGHT,
  context: ctx = defaultContext,
} = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ name, roughness, metalness });
  const c = new THREE.Color(colour);
  const facing = dot(normalView.normalize(), positionView.negate().normalize()).clamp(0, 1);
  m.emissiveNode = mix(vec3(c.r, c.g, c.b), vec3(1, 1, 1), facing.pow(3).mul(0.55)).mul(glow).mul(ctx.surface.neon);
  m.colorNode = vec3(0.02, 0.02, 0.02);
  if (nightOnly) {
    const lit = float(1).sub(smoothstep(nightConfig.sun[0], nightConfig.sun[1], ctx.sun.strength));
    m.emissiveNode = m.emissiveNode.mul(lit);
    m.colorNode = mix(vec3(c.r, c.g, c.b).mul(nightConfig.lens), vec3(0.02, 0.02, 0.02), lit);
  }
  m.userData.trace = { color: 0x050505, emissive: colour, emissiveIntensity: glow, roughness, metalness };
  return m;
}

/**
 * Full height-blended dual-PBR TSL surface material:
 * supports primary (`layerA`) and optional under-layer (`layerB`) blended via vertexColor.r + height maps
 * with a shadowed lip, optional POM, optional Quilez tiling break, macro tone drift, foot grime, upward dust,
 * and optional hybrid baked lighting.
 *
 * Each layer: `{ albedo, normal, ormh, tile?, gain?, flat?, hasHeight? }`.
 */
export function createLayeredSurfaceMaterial({
  name = 'layered-surface',
  layerA,
  layerB = null,
  blendAmount = 0,
  tint = '#ffffff',
  uvScale = 2.0,
  variation = null,
  quality = {},
  config: configOverrides = null,
  lightmap = null,
  aovis = null,
  env = null,
  lightSets = {},
  context: ctx = defaultContext,
} = {}) {
  const S = configOverrides ? { ...SURFACE, ...configOverrides } : SURFACE;
  const ownsVariation = !variation;
  const varTex = variation || makeVariationTexture();
  const material = new THREE.MeshStandardNodeMaterial({ name });
  const metres = uv().mul(uvScale);
  const world = positionWorld;
  const macro = texture(varTex, world.xz.add(world.y.mul(0.37)).div(S.variationSpan));

  const tileA = layerA.tile || S.repeat;
  let uvA = metres.div(tileA);
  // WebGPU allows 16 samplers per shader stage and each texture costs one. When both layers carry a
  // matching map, the two are stacked into one array and read with `.depth(0)` / `.depth(1)`, which
  // takes a two-layer surface from six samplers to three. A pair that cannot stack keeps two reads.
  const srcA = { albedo: layerA.albedo, normal: layerA.normal || null, ormh: layerA.ormh || null };
  const srcB = layerB ? { albedo: layerB.albedo, normal: layerB.normal || null, ormh: layerB.ormh || null } : null;
  const stacked = { albedo: null, normal: null, ormh: null };
  const stackedEntries = [];
  if (layerB) {
    for (const key of ['albedo', 'normal', 'ormh']) {
      const entry = acquireStackedPair(layerA[key], layerB[key], `${name}-${key}-layers`);
      if (!entry) continue;
      const { array } = entry;
      stackedEntries.push({ a: layerA[key], b: layerB[key], entry });
      stacked[key] = array;
      srcA[key] = (at) => texture(array, at).depth(int(0));
      srcB[key] = (at) => texture(array, at).depth(int(1));
    }
  }

  const steps = quality.parallax && layerA.hasHeight !== false ? quality.parallax : 0;
  if (steps && srcA.ormh) {
    uvA = parallaxOcclusion(srcA.ormh, uvA, S.parallaxDepth / tileA, steps, ctx.surface.parallax);
  }

  const gx = dFdx(metres.div(tileA)).mul(ctx.mip.scale);
  const gy = dFdy(metres.div(tileA)).mul(ctx.mip.scale);
  const read = quality.tilingBreak
    ? tilingBreakRead(uvA, gx, gy, varTex)
    : (map) => sampleOf(map)(uvA).grad(gx, gy);

  const albA = read(srcA.albedo);
  const nrmA = srcA.normal ? read(srcA.normal) : vec4(0.5, 0.5, 1, 1);
  const ormA = srcA.ormh ? read(srcA.ormh) : vec4(1, 0.8, 0, 0.5);

  const flatA = layerA.flat || 0;
  const baseA = flatA ? mix(albA.rgb, sampleOf(srcA.albedo)(uvA).level(7).rgb, flatA) : albA.rgb;
  const fineOrm = (orm, map, at, flat) =>
    flat && map
      ? vec4(mix(orm.r, float(1), flat), orm.g, orm.b, clamp(orm.a.sub(sampleOf(map)(at).level(6).a).mul(1.6).add(0.55), 0, 1))
      : orm;
  const ormAf = fineOrm(ormA, srcA.ormh, uvA, flatA);

  const uTint = uniform(new THREE.Color(tint));
  let albedo = baseA.mul(uTint).mul(vec3(...(layerA.gain || [1, 1, 1])));
  let nrm = nrmA.rgb;
  let orm = ormAf;

  if (layerB) {
    const tileB = layerB.tile || S.repeat;
    const uvB = metres.div(tileB);
    const albB = sampleOf(srcB.albedo)(uvB).bias(ctx.mip.bias);
    const nrmB = srcB.normal ? sampleOf(srcB.normal)(uvB).bias(ctx.mip.bias) : vec4(0.5, 0.5, 1, 1);
    const ormB = srcB.ormh ? sampleOf(srcB.ormh)(uvB).bias(ctx.mip.bias) : vec4(1, 0.8, 0, 0.5);
    const amount = uniform(blendAmount);
    const r = clamp(vertexColor().r.add(amount).add(macro.b.sub(0.5).mul(S.variationMix).mul(ctx.surface.detail)), 0, 1);
    const flatB = layerB.flat || 0;
    const ormBf = fineOrm(ormB, srcB.ormh, uvB, flatB);
    const ta = ormAf.a.add(float(1).sub(r)), tb = ormBf.a.add(r), top = max(ta, tb).sub(0.12);
    const wa = max(ta.sub(top), 0), wb = max(tb.sub(top), 0), t = wb.div(wa.add(wb).max(1e-5));
    const lip = smoothstep(0.02, 0.3, t).mul(float(1).sub(smoothstep(0.3, 0.75, t)));
    const baseB = flatB ? mix(albB.rgb, sampleOf(srcB.albedo)(uvB).level(7).rgb, flatB) : albB.rgb;
    albedo = mix(albedo, baseB.mul(vec3(...(layerB.gain || [1, 1, 1]))), t).mul(float(1).sub(lip.mul(0.2)));
    nrm = mix(nrm, nrmB.rgb, t);
    orm = mix(orm, ormBf, t);
  }

  const cavity = float(1).sub(float(1).sub(smoothstep(0.08, 0.55, orm.a)).mul(flatA ? 0 : 0.5));
  const tone = mix(1 - S.variationTone, 1 + S.variationTone, macro.r).mul(mix(0.94, 1.05, macro.g));
  const d = ctx.surface.detail;
  const foot = float(1).sub(smoothstep(0.0, S.grimeHeight, world.y.add(macro.g.sub(0.5).mul(1.4)))).mul(S.grimeAmount).mul(d);
  const upward = smoothstep(0.55, 0.92, normalWorld.y).mul(S.dustAmount).mul(mix(0.55, 1, macro.b)).mul(d);

  let colour = albedo.mul(cavity).mul(mix(float(1), tone, d));
  colour = mix(colour, vec3(...S.grime).mul(mix(0.8, 1.15, macro.r)), foot);
  colour = mix(colour, vec3(...S.dust), upward);

  material.colorNode = vec4(colour, 1);
  material.roughnessNode = clamp(mix(orm.g, float(0.95), max(foot, upward)), 0.2, 1);
  material.metalnessNode = orm.b.mul(float(1).sub(upward));
  material.normalNode = normalMap(nrm, vec2(S.normalScale, S.normalScale));
  material.userData.occlusion = orm.r.mul(cavity);
  /** The array texture each map is read from, or null where the two layers are read separately. */
  material.userData.stacked = stacked;
  material.userData.trace = {
    map: layerA.albedo,
    normalMap: layerA.normal || null,
    color: new THREE.Color(tint),
    roughness: 0.82,
    metalness: 0,
    lost: 'second height-blended layer, parallax, macro grime/dust',
  };

  if (lightmap) {
    applyBakedLight(material, { lightmap, aovis, env, lightSets, quality, context: ctx });
  } else {
    material.aoNode = material.userData.occlusion;
    if (lightSets.dynamic) material.lightsNode = lightSets.dynamic;
    if (env) material.envMap = env;
  }
  if (ownsVariation || stackedEntries.length) {
    const origDispose = material.dispose.bind(material);
    material.dispose = () => {
      if (ownsVariation) varTex.dispose();
      // The path tracer stand-in and the caller still hold the original layer textures; only the
      // stacked copies are released, and only when no other material shares them.
      for (const { a, b, entry } of stackedEntries.splice(0)) releaseStackedPair(a, b, entry);
      origDispose();
    };
  }
  return material;
}

/**
 * Lagarde empirical Specular Occlusion (Frostbite PBR):
 * Grounds dark metallic crevices and prevents diffuse AO cavities from leaking glowing IBL specular.
 * `SO = saturate((N·V + AO)^exp2(-16r - 1) - 1 + AO)`.
 */
export const specularOcclusion = Fn(([ndotv, aoVal, roughVal]) => {
  const exponent = exp2(float(-16).mul(roughVal).sub(1));
  return clamp(pow(ndotv.add(aoVal).max(1e-5), exponent).sub(1).add(aoVal), 0, 1);
});

/**
 * Russell Horizon Fade (Marmoset / Frostbite):
 * Attenuates grazing reflections that dip below the geometric surface hemisphere, suppressing
 * backface specular leaks on strongly normal-mapped surfaces. `h = min(1 + R·N, 1); return h²`.
 */
export const horizonFade = Fn(([reflectDir, geomNormal]) => {
  const h = min(float(1).add(dot(reflectDir, geomNormal)), float(1)).max(0);
  return h.mul(h);
});

/**
 * Microfacet Shadow-Terminator Softening (Chiang et al. / Conty Estevez):
 * Softens faceted self-shadowing across normal-mapped curved silhouettes when shading normal
 * diverges from geometric normal near the grazing light terminator.
 */
export const softenShadowTerminator = Fn(([shadingNormal, geomNormal, lightDir, strength = float(0.5)]) => {
  const cosI = dot(shadingNormal, lightDir).max(0);
  const cosG = dot(geomNormal, lightDir).max(0);
  const cosD = dot(shadingNormal, geomNormal).clamp(0.001, 1);
  const g = cosI.div(cosD.mul(cosD).max(0.05)).clamp(0, 1);
  const softened = g.mul(g).mul(float(3).sub(g.mul(2)));
  const factor = mix(float(1), softened, strength.mul(smoothstep(0.35, 0.0, cosG)));
  return clamp(factor, 0, 1);
});
