// Shared procedural PBR textures and geometry helpers for the directed-lighting demo scenes.
// Zero external asset files required.
import * as THREE from 'three/webgpu';

const textureSettings = { anisotropy: 1 };

/** Sets the sampler quality applied to textures created after this call (from the `anisotropy` quality setting). */
export function configureDemoTextures({ anisotropy = 1 } = {}) {
  textureSettings.anisotropy = anisotropy;
}

/** Generates procedural tileable PBR maps (albedo, normal, ORMH) with configurable block/brick/panel patterns. */
export function makeProceduralPBR({
  baseHex = '#d9c3a5',
  mortarHex = '#8d735a',
  rough = 0.78,
  metal = 0,
  scale = 8,
  pattern = 'brick', // 'brick' | 'grid' | 'corrugated' | 'rock'
  size = 256,
} = {}) {
  const height = new Float32Array(size * size);
  const hash = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
  const noise = (u, v, p) => {
    const x = u * p, y = v * p, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), m = (k) => ((k % p) + p) % p;
    const a = hash(m(xi), m(yi)), b = hash(m(xi + 1), m(yi)), c = hash(m(xi), m(yi + 1)), d = hash(m(xi + 1), m(yi + 1));
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };

  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const detail = noise(u, v, 8) * 0.5 + noise(u, v, 24) * 0.3 + noise(u, v, 64) * 0.2;
    let baseH = 1;
    if (pattern === 'brick') {
      const row = Math.floor(v * scale);
      const fu = (u * scale + (row % 2) * 0.5) % 1;
      const fv = (v * scale) % 1;
      baseH = Math.min(1, Math.min(fu, 1 - fu, fv, 1 - fv) * 14);
    } else if (pattern === 'grid') {
      const fu = (u * scale) % 1;
      const fv = (v * scale) % 1;
      baseH = Math.min(1, Math.min(fu, 1 - fu, fv, 1 - fv) * 20);
    } else if (pattern === 'corrugated') {
      baseH = 0.5 + 0.5 * Math.sin(u * Math.PI * 2 * scale);
    } else {
      baseH = noise(u, v, 4) * 0.55 + noise(u, v, 12) * 0.45;
    }
    height[y * size + x] = Math.max(0, Math.min(1, baseH * (0.65 + 0.35 * detail)));
  }

  const base = new THREE.Color(baseHex), mortar = new THREE.Color(mortarHex);
  const albData = new Uint8Array(size * size * 4);
  const nrmData = new Uint8Array(size * size * 4);
  const ormData = new Uint8Array(size * size * 4);

  const hAt = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const h = hAt(x, y);
    const c = mortar.clone().lerp(base, Math.min(1, h * 1.25));
    const grain = 0.9 + 0.2 * h;
    albData[i] = Math.min(255, Math.round(c.r * grain * 255));
    albData[i + 1] = Math.min(255, Math.round(c.g * grain * 255));
    albData[i + 2] = Math.min(255, Math.round(c.b * grain * 255));
    albData[i + 3] = 255;

    const dx = (hAt(x + 1, y) - hAt(x - 1, y)) * 2.6;
    const dy = (hAt(x, y + 1) - hAt(x, y - 1)) * 2.6;
    const len = Math.hypot(-dx, -dy, 1);
    nrmData[i] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
    nrmData[i + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
    nrmData[i + 2] = Math.round(((1 / len) * 0.5 + 0.5) * 255);
    nrmData[i + 3] = 255;

    ormData[i] = Math.round((0.55 + 0.45 * h) * 255);
    ormData[i + 1] = Math.round(Math.min(1, rough + (1 - h) * 0.15) * 255);
    ormData[i + 2] = Math.round(metal * 255);
    ormData[i + 3] = Math.round(h * 255);
  }

  const makeTex = (data, srgb) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = textureSettings.anisotropy;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { albedo: makeTex(albData, true), normal: makeTex(nrmData, false), ormh: makeTex(ormData, false) };
}

/** Procedural alpha-tested grass tuft texture for foliage wind + translucency demos. */
export function makeGrassTexture({ tint = [92, 138, 62], size = 128 } = {}) {
  const data = new Uint8Array(size * size * 4);
  const blades = [
    { x: 0.20, lean: -0.15, h: 0.72, w: 0.055 },
    { x: 0.35, lean: -0.06, h: 0.90, w: 0.06 },
    { x: 0.50, lean: 0.02, h: 0.96, w: 0.065 },
    { x: 0.65, lean: 0.09, h: 0.86, w: 0.06 },
    { x: 0.80, lean: 0.16, h: 0.68, w: 0.05 },
  ];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / (size - 1), v = 1 - y / (size - 1);
    let alpha = 0, shade = 0.7;
    for (const b of blades) {
      if (v > b.h) continue;
      const t = v / b.h;
      const cx = b.x + b.lean * t * t;
      const halfW = b.w * (1 - t * 0.85);
      const dist = Math.abs(u - cx) / Math.max(1e-4, halfW);
      if (dist < 1) {
        alpha = Math.max(alpha, Math.min(1, (1 - dist) * 3.5));
        shade = 0.55 + 0.45 * t;
      }
    }
    const i = (y * size + x) * 4;
    data[i] = Math.round(tint[0] * shade);
    data[i + 1] = Math.round(tint[1] * shade);
    data[i + 2] = Math.round(tint[2] * shade);
    data[i + 3] = Math.round(alpha * 255);
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = textureSettings.anisotropy;
  t.needsUpdate = true;
  return t;
}

/** Builds a 3-plane crossed grass tuft geometry with vertex color data (r: AO, g: tone, b: wind weight, a: phase). */
export function buildGrassTuftGeometry(width = 0.9, height = 0.85) {
  const planes = [];
  for (let k = 0; k < 3; k++) {
    const p = new THREE.PlaneGeometry(width, height, 1, 4);
    p.translate(0, height / 2, 0);
    p.rotateY((k * Math.PI) / 3);
    const pos = p.attributes.position;
    const col = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const h = Math.max(0, Math.min(1, pos.getY(i) / height));
      col[i * 4] = 0.35 + 0.65 * h;
      col[i * 4 + 1] = 0.3 + 0.4 * (k / 2);
      col[i * 4 + 2] = h * h;
      col[i * 4 + 3] = k * 0.33;
    }
    p.setAttribute('color', new THREE.BufferAttribute(col, 4));
    planes.push(p);
  }
  const count = planes.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2), col = new Float32Array(count * 4);
  const idx = [];
  let vOff = 0;
  for (const g of planes) {
    pos.set(g.attributes.position.array, vOff * 3);
    nrm.set(g.attributes.normal.array, vOff * 3);
    uvs.set(g.attributes.uv.array, vOff * 2);
    col.set(g.attributes.color.array, vOff * 4);
    for (const i of g.index.array) idx.push(i + vOff);
    vOff += g.attributes.position.count;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(col, 4));
  merged.setIndex(idx);
  return merged;
}

/** Helper to paint vertex-color red blend weights toward the bottom of a box mesh (for plaster-over-stone wear). */
export function makeWeatheredBox(w, h, d, lowHeight = 1.2) {
  const geom = new THREE.BoxGeometry(w, h, d);
  const colors = new Float32Array(geom.attributes.position.count * 3);
  for (let i = 0; i < geom.attributes.position.count; i++) {
    const py = geom.attributes.position.getY(i) + h / 2;
    colors[i * 3] = py < lowHeight ? 0.65 : 0.12;
    colors[i * 3 + 1] = 0;
    colors[i * 3 + 2] = 0;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geom;
}
