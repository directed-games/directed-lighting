// Shadow and occlusion draw-call optimizers + instanced ground contact shadows:
// - `mergeStillShadows` & `mergeInstanceShadows`: collapse opaque static & instanced shadow casters
//   into 1–2 shadow-only meshes on `SHADOW_ONLY` layer so CSM shadow passes stay cheap.
// - `mergeStillDepth` & `mirrorInstances`: build a lightweight depth/normal prepass scene for GTAO & SSS.
// - `createContactShadows`: single-draw-call soft shadow patches under dynamic characters/objects.
import * as THREE from 'three/webgpu';
import {
  instancedBufferAttribute, uv, length, float, smoothstep, vec2, vec3, positionGeometry, uniform,
  Fn, floor, texture, reference, renderGroup,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Dedicated Three.js layer rendered only by shadow cameras. */
export const SHADOW_ONLY = 3;

/** Enables both the default layer (0) and `SHADOW_ONLY` on a light's shadow camera. */
export function enableShadowLayer(light) {
  light.shadow.camera.layers.enable(0);
  light.shadow.camera.layers.enable(SHADOW_ONLY);
}

/**
 * Shows the shadow proxies to `sun` and to every shadow-casting light under `root`. Merging turns
 * `castShadow` off on the original meshes, so a light that cannot see `SHADOW_ONLY` loses them entirely.
 */
function showProxiesToLights(root, sun, write) {
  const show = (light) => {
    if (!write) { enableShadowLayer(light); return; }
    const layers = light.shadow.camera.layers, mask = layers.mask | 1 | (1 << SHADOW_ONLY);
    if (layers.mask !== mask) write(layers, 'mask', mask);
  };
  if (sun) show(sun);
  root.traverse((o) => { if (o.isLight && o.castShadow && o.shadow) show(o); });
}

/** Whether `material` casts a solid opaque shadow (no transparency or alpha test). */
export const solidShadow = (material) =>
  !!material && !Array.isArray(material) && !material.transparent && !(material.alphaTest > 0)
  && !material.alphaMap && !material.opacityNode && !material.alphaTestNode;

/** Merges static opaque meshes into depth+normal proxy meshes under `root` for the GTAO/SSS prepass. */
export function mergeStillDepth(root, meshes) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert(), m = new THREE.Matrix4();
  const bySide = new Map();
  let merged = 0;
  for (const o of meshes) {
    const material = o.material;
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.visible || !solidShadow(material)) continue;
    const src = o.geometry.attributes.position, nrm = o.geometry.attributes.normal, n = src.count;
    if (!nrm) continue;
    const xyz = new Float32Array(n * 3), dir = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      xyz[i * 3] = src.getX(i); xyz[i * 3 + 1] = src.getY(i); xyz[i * 3 + 2] = src.getZ(i);
      dir[i * 3] = nrm.getX(i); dir[i * 3 + 1] = nrm.getY(i); dir[i * 3 + 2] = nrm.getZ(i);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(dir, 3));
    g.setIndex(o.geometry.index ? o.geometry.index.clone() : [...Array(n).keys()]);
    g.applyMatrix4(m.multiplyMatrices(toRoot, o.matrixWorld));
    const side = material.side;
    if (!bySide.has(side)) bySide.set(side, []);
    bySide.get(side).push(g);
    merged++;
  }
  const proxies = [];
  for (const [side, parts] of bySide) {
    const geometry = mergeGeometries(parts);
    for (const g of parts) g.dispose();
    geometry.computeBoundingSphere();
    const proxy = new THREE.Mesh(geometry, new THREE.MeshBasicNodeMaterial({ name: 'occlusion-proxy', side }));
    proxy.castShadow = false; proxy.receiveShadow = false; proxy.frustumCulled = false;
    proxy.name = 'occlusion-proxy';
    root.add(proxy);
    proxies.push(proxy);
  }
  return { merged, proxies };
}

/** Mirrors instanced meshes into `root` sharing geometry and instance buffers; call `sync()` each frame. */
export function mirrorInstances(root, meshes) {
  const material = new THREE.MeshBasicNodeMaterial({ name: 'occlusion-proxy', side: THREE.DoubleSide });
  const pairs = meshes.map((m) => {
    const copy = new THREE.InstancedMesh(m.geometry, material, m.instanceMatrix.count);
    copy.instanceMatrix = m.instanceMatrix;
    copy.frustumCulled = false;
    copy.count = 0;
    if (m.morphTexture) copy.morphTexture = m.morphTexture;
    root.add(copy);
    return [m, copy];
  });
  return { sync() { for (const [m, copy] of pairs) { copy.count = m.count; copy.visible = m.visible; } } };
}

/**
 * Merges static instanced casters (`[{ geometry, material, matrices, owners }]`) into 1–2 shadow-only meshes,
 * visible to `sun` and to every shadow-casting light already under `root`.
 */
export function mergeInstanceShadows(root, entries, sun) {
  const bySide = new Map(), owners = new Set();
  let instances = 0;
  for (const e of entries) {
    const material = e.material;
    if (!e.matrices.length || !solidShadow(material)) continue;
    if (e.owners.some((o) => !o.castShadow)) continue;
    const src = e.geometry.attributes.position, n = src.count, xyz = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { xyz[i * 3] = src.getX(i); xyz[i * 3 + 1] = src.getY(i); xyz[i * 3 + 2] = src.getZ(i); }
    const index = e.geometry.index ? e.geometry.index.array : null;
    const side = material.shadowSide ?? ({ [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide })[material.side];
    if (!bySide.has(side)) bySide.set(side, []);
    bySide.get(side).push({ xyz, index, n, matrices: e.matrices });
    for (const o of e.owners) owners.add(o);
    instances += e.matrices.length;
  }
  const proxies = [], v = new THREE.Vector3();
  let triangles = 0;
  for (const [side, list] of bySide) {
    let verts = 0, indices = 0;
    for (const s of list) { verts += s.n * s.matrices.length; indices += (s.index ? s.index.length : s.n) * s.matrices.length; }
    const position = new Float32Array(verts * 3);
    const index = verts > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
    let vo = 0, io = 0;
    for (const s of list) for (const mat of s.matrices) {
      for (let i = 0; i < s.n; i++) {
        v.set(s.xyz[i * 3], s.xyz[i * 3 + 1], s.xyz[i * 3 + 2]).applyMatrix4(mat);
        const k = (vo + i) * 3;
        position[k] = v.x; position[k + 1] = v.y; position[k + 2] = v.z;
      }
      if (s.index) for (let i = 0; i < s.index.length; i++) index[io++] = s.index[i] + vo;
      else for (let i = 0; i < s.n; i++) index[io++] = vo + i;
      vo += s.n;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.computeBoundingSphere();
    const proxy = new THREE.Mesh(geometry, new THREE.MeshBasicNodeMaterial({ name: 'shadow-proxy', side, shadowSide: side, colorWrite: false }));
    proxy.layers.set(SHADOW_ONLY);
    proxy.castShadow = true; proxy.receiveShadow = false;
    proxy.userData.shadowProxy = true;
    proxy.name = `shadow-proxy-instances-${side === THREE.DoubleSide ? 'both' : 'one'}`;
    root.add(proxy);
    proxies.push(proxy);
    triangles += indices / 3;
  }
  if (proxies.length) {
    showProxiesToLights(root, sun);
    for (const o of owners) { o.castShadow = false; o.userData.mergedShadow = true; }
  }
  return { merged: instances, proxies, triangles };
}

/**
 * Merges static opaque meshes into shadow-only proxies under `root`, visible to `sun` and to every
 * shadow-casting light already under `root`. Call `enableShadowLayer(light)` on lights added later.
 * With `ledger`, the writes to the merged meshes and the lights' shadow layers go through it.
 * `casters` lists the meshes whose shadows the proxies now draw.
 */
export function mergeStillShadows(root, meshes, sun, { ledger = null } = {}) {
  const write = ledger ? (target, key, value) => ledger.set(target, key, value) : null;
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert(), m = new THREE.Matrix4();
  const bySide = new Map(), merged = [];
  for (const o of meshes) {
    const material = o.material;
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.castShadow || !o.visible || !solidShadow(material)) continue;
    const src = o.geometry.attributes.position, n = src.count, xyz = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { xyz[i * 3] = src.getX(i); xyz[i * 3 + 1] = src.getY(i); xyz[i * 3 + 2] = src.getZ(i); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
    g.setIndex(o.geometry.index ? o.geometry.index.clone() : [...Array(n).keys()]);
    g.applyMatrix4(m.multiplyMatrices(toRoot, o.matrixWorld));
    const side = material.shadowSide ?? ({ [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide })[material.side];
    if (!bySide.has(side)) bySide.set(side, []);
    bySide.get(side).push(g);
    merged.push(o);
  }
  const proxies = [];
  let triangles = 0;
  for (const [side, parts] of bySide) {
    const geometry = mergeGeometries(parts);
    for (const g of parts) g.dispose();
    geometry.computeBoundingSphere();
    const proxy = new THREE.Mesh(geometry, new THREE.MeshBasicNodeMaterial({ name: 'shadow-proxy', side, shadowSide: side, colorWrite: false }));
    proxy.layers.set(SHADOW_ONLY);
    proxy.castShadow = true; proxy.receiveShadow = false;
    proxy.userData.shadowProxy = true;
    proxy.name = `shadow-proxy-${side === THREE.DoubleSide ? 'cloth' : 'walls'}`;
    root.add(proxy);
    proxies.push(proxy);
    triangles += geometry.index.count / 3;
  }
  if (proxies.length) {
    showProxiesToLights(root, sun, write);
    for (const o of merged) {
      if (write) { write(o, 'castShadow', false); write(o.userData, 'mergedShadow', true); }
      else { o.castShadow = false; o.userData.mergedShadow = true; }
    }
  }
  return { merged: merged.length, proxies, triangles, casters: proxies.length ? merged : [] };
}

export const CONTACT = {
  max: 1200,
  strength: 0.8,
  softness: 0.35,
  lift: 0.03,
  fadeHeight: 1.6,
};

/** Single-draw-call instanced soft contact shadows beneath figures or dynamic props. */
export function createContactShadows(scene, config = CONTACT, { worldScale = 1 } = {}) {
  const C = { ...CONTACT, ...config };
  C.lift *= worldScale;
  C.fadeHeight *= worldScale;
  const place = new THREE.InstancedBufferAttribute(new Float32Array(C.max * 4), 4);
  const shade = new THREE.InstancedBufferAttribute(new Float32Array(C.max), 1);
  const strength = uniform(C.strength), softness = uniform(C.softness);
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const a = instancedBufferAttribute(place), k = instancedBufferAttribute(shade);
  material.positionNode = vec3(positionGeometry.x.mul(a.w), C.lift, positionGeometry.z.mul(a.w)).add(a.xyz);
  material.colorNode = vec3(0.02, 0.015, 0.02);
  const d = length(uv().sub(0.5).mul(2));
  material.opacityNode = float(1).sub(smoothstep(float(0), float(1), d)).pow(softness.mul(2).add(1)).mul(strength).mul(k);

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), material);
  mesh.count = 0; mesh.frustumCulled = false; mesh.renderOrder = 1; mesh.visible = false;
  mesh.castShadow = mesh.receiveShadow = false;
  scene.add(mesh);

  let enabled = true;
  const groups = new Map();
  function group(name, shown = () => true) {
    if (groups.has(name)) return groups.get(name);
    const g = {
      data: new Float32Array(C.max * 5),
      n: 0,
      shown,
      begin() { g.n = 0; },
      add(x, ground, z, r, y = ground, dark = 1) {
        if (g.n >= C.max || !enabled) return;
        const up = Math.max(0, y - ground), factor = dark * Math.max(0, 1 - up / C.fadeHeight);
        if (factor <= 0.01) return;
        const j = g.n++ * 5;
        g.data[j] = x; g.data[j + 1] = ground; g.data[j + 2] = z; g.data[j + 3] = r * (1 + up * 0.25); g.data[j + 4] = factor;
      },
    };
    groups.set(name, g);
    return g;
  }

  return {
    config: C,
    mesh,
    strength,
    softness,
    group,
    commit() {
      let n = 0;
      const p = place.array, kArr = shade.array;
      if (enabled) {
        for (const g of groups.values()) {
          if (!g.shown()) continue;
          for (let i = 0; i < g.n && n < C.max; i++, n++) {
            const j = i * 5;
            p.set(g.data.subarray(j, j + 4), n * 4);
            kArr[n] = g.data[j + 4];
          }
        }
      }
      mesh.count = n;
      mesh.visible = n > 0;
      place.needsUpdate = shade.needsUpdate = true;
    },
    setEnabled(on) { enabled = !!on; if (!enabled) mesh.visible = false; },
    get enabled() { return enabled; },
    dispose() { mesh.geometry.dispose(); material.dispose(); scene.remove(mesh); },
  };
}

/**
 * Wraps static architectural meshes in a Three.js r187 `THREE.BundleGroup` so WebGPU records their
 * draw calls once into a GPU `GPURenderBundle`, cutting per-mesh CPU uniform-bind overhead dramatically.
 * Falls back cleanly to a plain `THREE.Group` if `BundleGroup` is unavailable.
 */
export function createStaticBundle(meshes = [], { name = 'static-render-bundle', staticMode = true } = {}) {
  const GroupCtor = typeof THREE.BundleGroup === 'function' ? THREE.BundleGroup : THREE.Group;
  const bundle = new GroupCtor();
  bundle.name = name;
  if ('static' in bundle) bundle.static = staticMode;
  for (const m of meshes) {
    if (m && m.isObject3D) bundle.add(m);
  }
  return {
    bundle,
    get isBundleGroup() { return !!bundle.isBundleGroup; },
    get count() { return bundle.children.length; },
    add(...objects) {
      for (const o of objects) if (o && o.isObject3D) bundle.add(o);
      bundle.needsUpdate = true;
    },
    markDirty() { bundle.needsUpdate = true; },
    dispose() { bundle.clear(); },
  };
}

// Deterministic noise-free shadow comparison tent filter (MJP / The Witness bilinear weights):
// avoids Three.js r182+ PCFShadowMap's per-pixel interleaved-gradient-noise rotation boil on thin
// geometry when running without temporal anti-aliasing (MSAA / FXAA / SMAA / none).
const makeTentFilter = (n) => Fn(({ depthTexture, shadowCoord, shadow, depthLayer }) => {
  const tap = (uvCoord) => {
    let d = texture(depthTexture, uvCoord);
    if (depthTexture.isArrayTexture) d = d.depth(depthLayer);
    return d.compare(shadowCoord.z);
  };
  const size = reference('mapSize', 'vec2', shadow).setGroup(renderGroup);
  const uvPx = shadowCoord.xy.mul(size);
  const base = floor(uvPx.add(0.5)).toVar();
  const f = uvPx.add(0.5).sub(base).toVar();
  const o = base.sub(0.5);
  const w = n === 5
    ? [f.mul(-3.0).add(4.0), vec2(7.0), f.mul(3.0).add(1.0)]
    : [f.mul(-2.0).add(3.0), f.mul(2.0).add(1.0)];
  const p = n === 5
    ? [f.mul(-2.0).add(3.0).div(w[0]).sub(2.0), f.add(3.0).div(7.0), f.div(w[2]).add(2.0)]
    : [f.negate().add(2.0).div(w[0]).sub(1.0), f.div(w[1]).add(1.0)];
  let sum = float(0.0);
  for (let j = 0; j < w.length; j++) for (let i = 0; i < w.length; i++) {
    sum = sum.add(tap(o.add(vec2(p[i].x, p[j].y)).div(size)).mul(w[i].x.mul(w[j].y)));
  }
  return sum.div(n === 5 ? 144.0 : 16.0);
});

const steadyFilters = {};

/**
 * Installs a noise-free 5x5 (`texels = 5`, 9 bilinear taps) or 3x3 (`texels = 3`, 4 bilinear taps)
 * tent filter on `light.shadow.filterNode`, and wraps `shadow.clone` so `CSMShadowNode` cascade
 * copies retain the filter (`LightShadow.copy` omits `filterNode`). Call before the first render.
 */
export function steadyShadow(light, texels = 5) {
  const shadow = light && light.shadow;
  if (!shadow) return false;
  const n = texels === 3 ? 3 : 5;
  shadow.filterNode = steadyFilters[n] || (steadyFilters[n] = makeTentFilter(n));
  if (!shadow.__steadyWrapped) {
    const origClone = shadow.clone.bind(shadow);
    shadow.clone = () => {
      const c = origClone();
      c.filterNode = shadow.filterNode;
      return c;
    };
    shadow.__steadyWrapped = true;
  }
  return true;
}
