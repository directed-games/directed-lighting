// Take-over steps. Lights: each adopted PointLight or SpotLight is zeroed and drives a slot in a fixed kit
// pool instead, so adding lights never forces shader recompiles; the pool reads the light live, so game code
// that moves, recolours or dims it keeps working. Materials: glass, water and foliage slots get the kit's
// materials, keeping their authored maps, within the 16-sampler budget.
import * as THREE from 'three/webgpu';
import { createLampPools, createLampPoolController } from './lamps.js';
import { createSpotLightPool, createSpotLightController } from './areaLights.js';
import { createWaterMaterial, createGlassMaterial } from './shaders/water.js';
import { createFoliageMaterial } from './shaders/foliage.js';
import { estimateMaterialSamplers, SAMPLER_BUDGET_LIMIT } from './diagnostics.js';

const nameOf = (light) => `${(light && light.type) || typeof light} "${(light && (light.name || light.uuid)) || String(light)}"`;

/** True when `light` and every ancestor are visible and its top ancestor is `scene` (not removed). */
function shown(light, scene) {
  let o = light;
  for (; o.parent; o = o.parent) if (!o.visible) return false;
  return o === scene && o.visible;
}

/**
 * Creates the fixed point and spot pools in `scene` and adopts game lights into them.
 * `caps`: `{ point, spot, spotShadows }` pool sizes (shadowed spots cost one sampler each).
 * `ledger`: every adoption is one entry, so a revert gives the game its lights back.
 * `enabled()`: false while the rig shows the game's own look; lights adopted then wait for reapply.
 * `skips`: array that every skip is pushed onto, cumulatively; a light adopted later leaves it.
 *
 * While adopted, `light.intensity` reads 0 (so do clone() and toJSON()): game writes land in
 * `light.userData.directedLighting.intensity`. Shadowed spots get the castShadow slots first; a light removed
 * from `scene` goes dark. A spot with a `map` recompiles shaders on adoption and on slot switches between
 * textured and untextured spots (three's light set hash includes the map), so it warns once per such light.
 */
export function createLightAdopter({ scene, ledger, caps, enabled = () => true, skips = [], context } = {}) {
  const point = createLampPools(scene, { point: caps.point }).point;
  const spot = createSpotLightPool(scene, { count: caps.spot, shadowCount: Math.min(caps.spotShadows, caps.spot) });
  const sources = { point: [], spot: [] };
  const lamps = createLampPoolController({ pools: { point }, sources: { point: sources.point }, context });
  const spots = createSpotLightController({ pool: spot, sources: sources.spot, context });
  // light -> { kind, source, entry }
  const adopted = new Map();
  let warnedShadow = false;
  const warnedMap = new WeakSet();

  const makeEntry = (light, state) => ({
    target: light,
    apply() {
      if (state.applied) return;
      state.applied = true;
      const data = light.userData.directedLighting;
      state.createdData = !data;
      state.hadKey = !!data && Object.prototype.hasOwnProperty.call(data, 'intensity');
      state.oldKey = state.hadKey ? data.intensity : undefined;
      const store = data || (light.userData.directedLighting = {});
      store.intensity = light.intensity;
      Object.defineProperty(light, 'intensity', {
        configurable: true,
        enumerable: true,
        get: () => 0,
        set: (v) => { store.intensity = v; },
      });
      state.castShadow = light.castShadow;
      light.castShadow = false;
    },
    revert() {
      if (!state.applied) return;
      state.applied = false;
      const store = light.userData.directedLighting;
      const value = store.intensity;
      delete light.intensity;
      light.intensity = value;
      light.castShadow = state.castShadow;
      if (state.createdData) delete light.userData.directedLighting;
      else if (state.hadKey) store.intensity = state.oldKey;
      else delete store.intensity;
    },
  });

  const makeSource = (light, kind, state) => {
    const at = new THREE.Vector3();
    const aim = new THREE.Vector3();
    const source = {
      get at() { light.updateWorldMatrix(true, false); return light.getWorldPosition(at); },
      get colour() { return light.color; },
      get strength() { return state.applied ? light.userData.directedLighting.intensity : 0; },
      get reach() { return light.distance; },
      // The light's own castShadow from before adoption: shadowed spots get the castShadow pool slots.
      get shadow() { return !!state.castShadow; },
      gain: () => (state.applied && !state.released && shown(light, scene) ? 1 : 0),
    };
    if (kind === 'spot') {
      Object.defineProperties(source, {
        target: { get() { light.target.updateWorldMatrix(true, false); return light.target.getWorldPosition(aim); } },
        angle: { get() { return light.angle; } },
        penumbra: { get() { return light.penumbra; } },
        map: { get() { return light.map; } },
      });
    }
    return source;
  };

  return {
    pools: { point, spot },

    /** True while `light` is adopted (released lights are not). */
    isAdopted(light) { return adopted.has(light); },

    adopt(lights = []) {
      const out = { adopted: [], skipped: [] };
      const full = { point: 0, spot: 0 };
      const unsupported = [];
      const skip = (light, reason) => {
        out.skipped.push({ light, reason });
        skips.push({ light, reason });
      };
      let shadowed = null;
      const textured = [];
      for (const light of lights) {
        if (adopted.has(light)) continue;
        const kind = light && light.isSpotLight ? 'spot' : (light && light.isPointLight ? 'point' : null);
        if (!kind) { skip(light, 'unsupported type'); unsupported.push(light); continue; }
        const capacity = kind === 'point' ? point.length : spot.length;
        if (sources[kind].length >= capacity) { skip(light, 'pool full'); full[kind]++; continue; }
        if (light.castShadow && !shadowed) shadowed = light;
        if (kind === 'spot' && light.map && !warnedMap.has(light)) { warnedMap.add(light); textured.push(light); }
        const state = { applied: false, released: false };
        const entry = makeEntry(light, state);
        const source = makeSource(light, kind, state);
        ledger.add(entry);
        if (!enabled()) entry.revert();
        sources[kind].push(source);
        adopted.set(light, { kind, source, entry, state });
        out.adopted.push(light);
        // A light skipped earlier and adopted now is no longer a skip.
        for (let i = skips.length - 1; i >= 0; i--) if (skips[i].light === light) skips.splice(i, 1);
      }
      if (unsupported.length) {
        console.warn(`directed-lighting: adoptLights skipped ${unsupported.map(nameOf).join(', ')} (reason 'unsupported type'). Cause: only PointLight or SpotLight objects can drive the kit's pools. Fix: pass only PointLights and SpotLights to rig.adoptLights and keep other lights as they are.`);
      }
      if (full.point || full.spot) {
        const need = [];
        if (full.point) need.push(`point: ${point.length + full.point}`);
        if (full.spot) need.push(`spot: ${spot.length + full.spot}`);
        console.warn(`directed-lighting: adoptLights skipped ${full.point + full.spot} light(s) (reason 'pool full'). Cause: the kit's fixed pools hold ${point.length} point and ${spot.length} spot light(s) and are already taken. Fix: pass pools: { ${need.join(', ')} } to createDirectedLighting, or release lights you no longer need with rig.releaseLights.`);
      }
      if (shadowed && !warnedShadow) {
        warnedShadow = true;
        console.warn(`directed-lighting: adoptLights turned castShadow off on ${nameOf(shadowed)}, which causes a one-time shader recompile, and adopted point lights lose their shadows. Cause: an adopted light is drawn by the kit's pools; the point pool casts no shadows and only the first pools.spotShadows spot slots do. Fix: keep shadowed point lights unadopted, set castShadow = false on lights before adopting them (or adopt before the first render), and raise pools.spotShadows for shadowed spots.`);
      }
      for (const light of textured) {
        console.warn(`directed-lighting: adoptLights took ${nameOf(light)}, which has a map (cookie texture); the shaders recompile now and each time a pool slot switches between a textured and an untextured spot. Cause: three's light set hash includes the cookie texture of every spot. Fix: give every adopted spot the same map, or keep textured spots unadopted.`);
      }
      return out;
    },

    release(lights = [...adopted.keys()]) {
      for (const light of lights) {
        const rec = adopted.get(light);
        if (!rec) continue;
        rec.entry.revert();
        rec.state.released = true;
        ledger.forget(light);
        const list = sources[rec.kind];
        list.splice(list.indexOf(rec.source), 1);
        adopted.delete(light);
      }
    },

    update(camera, dt) {
      // Adopted lights carry their full intensity: the baked lamp share does not apply.
      lamps.update(camera, dt, 1);
      spots.update(camera, dt, 1);
    },
  };
}

export const DEFAULT_GLTF_PATTERNS = {
  glass: /glass|window|crystal|lens|bottle/i,
  water: /water|pond|pool|river|lagoon|puddle/i,
  foliage: /leaf|leaves|foliage|canopy|bush|fern|hedge|grass/i,
};
const MATERIAL_KINDS = ['glass', 'water', 'foliage'];
// Authored texture slots an upgrade keeps, each with the node slot that wins when the kit shader sets it.
const AUTHORED_MAPS = {
  map: 'colorNode',
  normalMap: 'normalNode',
  roughnessMap: 'roughnessNode',
  metalnessMap: 'metalnessNode',
  aoMap: 'aoNode',
  emissiveMap: 'emissiveNode',
};
// Every material adoptMaterials made -> its kind, so a second call leaves it alone.
const kitMaterials = new WeakMap();

const meshName = (mesh) => `"${mesh.name || mesh.uuid}"`;
const materialName = (m) => `"${m.name || m.uuid}"`;

/**
 * The kind (`glass`, `water`, `foliage`) a material slot looks like, or null. A `userData.directedLighting.kind`
 * tag on the material (or on a single-material mesh) wins over the name patterns; a tag outside `kinds`
 * (such as 'none') keeps the slot as authored. Patterns test the material name, plus the mesh name when the
 * mesh has one material (a multi-material mesh's name says nothing about one slot).
 */
function kindOf(mesh, material, single, patterns, kinds) {
  const own = material.userData && material.userData.directedLighting;
  const meshTag = single && mesh.userData ? mesh.userData.directedLighting : null;
  const tag = (own && own.kind) || (meshTag && meshTag.kind) || null;
  if (tag) return kinds.includes(tag) ? tag : null;
  const text = single ? `${material.name || ''} ${mesh.name || ''}` : (material.name || '');
  for (const kind of kinds) if (patterns[kind] && patterns[kind].test(text)) return kind;
  return null;
}

/** True for a material the kit made (its factories tag `userData.directedLighting.kitMaterial`). */
const isKitMaterial = (m) => kitMaterials.has(m) || !!(m.userData && m.userData.directedLighting && m.userData.directedLighting.kitMaterial);

/**
 * Every mesh material slot under `root` that looks like glass, water or foliage: `{ mesh, slot, material, kind }`.
 * Skips meshes in `owned` (the rig's own objects) and materials the kit made.
 */
export function detectMaterials(root, { patterns = DEFAULT_GLTF_PATTERNS, kinds = MATERIAL_KINDS, owned = null } = {}) {
  const found = [];
  root.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) || !o.material || (owned && owned.has(o))) return;
    const single = !Array.isArray(o.material);
    (single ? [o.material] : o.material).forEach((material, slot) => {
      if (!material || isKitMaterial(material)) return;
      const kind = kindOf(o, material, single, patterns, kinds);
      if (kind) found.push({ mesh: o, slot, material, kind });
    });
  });
  return found;
}

function build(kind, mesh, from, { env, lightSets, context, sunDir }) {
  if (kind === 'glass') {
    return createGlassMaterial({
      name: from.name || `${mesh.name}-glass`,
      colour: from.color ? `#${from.color.getHexString()}` : '#e8f5ff',
      roughness: Math.min(0.15, from.roughness ?? 0.04),
      env,
      lightSets,
    });
  }
  if (kind === 'water') {
    return createWaterMaterial({ name: from.name || `${mesh.name}-water`, env, lightSets, context });
  }
  return createFoliageMaterial({
    name: from.name || `${mesh.name}-foliage`,
    albedo: from.map,
    normal: from.normalMap || null,
    sunDir,
    lightSets,
    context,
  });
}

/** Copies the authored maps the kit shader does not replace with its own node, with the values that scale them. */
function keepMaps(from, to) {
  for (const [slot, node] of Object.entries(AUTHORED_MAPS)) {
    if (!from[slot] || to[node] || to[slot]) continue;
    to[slot] = from[slot];
    if (slot === 'normalMap' && from.normalScale) to.normalScale.copy(from.normalScale);
    if (slot === 'aoMap') to.aoMapIntensity = from.aoMapIntensity ?? 1;
    if (slot === 'emissiveMap' && from.emissive) {
      to.emissive.copy(from.emissive);
      to.emissiveIntensity = from.emissiveIntensity ?? 1;
    }
  }
}

/**
 * Takes over the game's materials: each mesh material slot (arrays per index) that looks like glass, water or
 * foliage (a `userData.directedLighting.kind` tag, else `patterns` on the names) gets the kit's material.
 * Authored `map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap` and `emissiveMap` carry over unless the
 * kit shader drives that channel itself (water's colour and wave normals; foliage reads `map` as its albedo and
 * `normalMap` as its relief). Foliage needs a `map`. A slot whose upgrade the sampler estimate puts over 16 per
 * stage stays as authored, with a warning. The estimate counts `scene`'s lights and environment: add the model
 * to the scene before calling this (the rig passes its own scene, so rig.adoptMaterials may run before). Shadow
 * flags: a mesh whose every slot is now glass or water stops casting, one with a foliage slot casts, a mixed
 * mesh (say glass and an opaque frame) keeps its castShadow, so its glass slot still casts, and every upgraded
 * mesh receives. Meshes in `owned` and materials the kit made are left alone.
 *
 * `ledger`: slot swaps (the mesh's 'material', or the material array at the slot index) and shadow flags go
 * through it, so a revert gives the game its materials back; without one, writes are direct.
 * `enabled()`: false while the rig shows the game's own look; writes then wait for reapply.
 * `kinds`: which kinds to upgrade. `sunDir`: initial sun direction for foliage.
 * `scene`: the scene the materials are drawn in (default: `root`'s top ancestor).
 */
export function adoptMaterials(gltfOrRoot, {
  env = null,
  lightSets = {},
  context,
  patterns = DEFAULT_GLTF_PATTERNS,
  ledger = null,
  sunDir = null,
  kinds = MATERIAL_KINDS,
  enabled = () => true,
  scene = null,
  owned = null,
} = {}) {
  const root = gltfOrRoot && gltfOrRoot.scene ? gltfOrRoot.scene : gltfOrRoot;
  if (!root || !root.traverse) {
    throw new Error(`adoptMaterials: expected a GLTF result ({ scene }) or Object3D, got ${String(gltfOrRoot)}. Cause: the loader result or mesh was not passed (or is still a Promise). Fix: pass the loaded gltf, gltf.scene or a mesh, e.g. rig.adoptMaterials(await loader.loadAsync(url)).`);
  }
  // The scene's lights and environment add samplers to every lit material.
  if (!scene) {
    scene = root;
    while (scene.parent) scene = scene.parent;
  }
  const write = (target, key, value) => {
    if (target[key] === value) return;
    if (!ledger) { target[key] = value; return; }
    ledger.set(target, key, value);
    if (!enabled()) target[key] = ledger.original(target, key);
  };

  const out = { upgraded: [], skipped: [] };
  // mesh -> slot -> kind upgraded in this call
  const touched = new Map();
  for (const { mesh, slot, material: from, kind } of detectMaterials(root, { patterns, kinds, owned })) {
    // While disabled the mesh still holds the game's original material; skip slots already upgraded in the ledger.
    const recorded = ledger && typeof ledger.value === 'function'
      ? (Array.isArray(mesh.material) ? ledger.value(mesh.material, slot) : ledger.value(mesh, 'material'))
      : null;
    if (recorded && isKitMaterial(recorded)) continue;
    if (kind === 'foliage' && !from.map) {
      out.skipped.push({ mesh, slot, reason: 'no map' });
      const tag = from.userData && from.userData.directedLighting;
      if (tag && tag.kind === 'foliage') {
        console.warn(`directed-lighting: adoptMaterials left material ${materialName(from)} (slot ${slot} of mesh ${meshName(mesh)}) as authored (reason 'no map'). Cause: it is tagged kind 'foliage', and the foliage shader colours leaves from the material's map, which it does not have. Fix: give the material its leaf texture as map, or tag it with another kind.`);
      }
      continue;
    }
    const to = build(kind, mesh, from, { env, lightSets, context, sunDir });
    keepMaps(from, to);
    const samplers = estimateMaterialSamplers(to, scene);
    if (samplers > SAMPLER_BUDGET_LIMIT) {
      to.dispose();
      out.skipped.push({ mesh, slot, reason: 'sampler budget' });
      console.warn(`directed-lighting: adoptMaterials left material ${materialName(from)} (slot ${slot} of mesh ${meshName(mesh)}) as authored (reason 'sampler budget'). Cause: the kit's ${kind} material with its authored maps and the scene's lights needs an estimated ${samplers} samplers, over WebGPU's ${SAMPLER_BUDGET_LIMIT} per shader stage. Fix: remove maps this material does not need (aoMap, emissiveMap, metalnessMap), take cookie maps or castShadow off spot lights in the scene, or tag it userData.directedLighting = { kind: 'none' } to keep it as authored.`);
      continue;
    }
    kitMaterials.set(to, kind);
    if (Array.isArray(mesh.material)) write(mesh.material, slot, to);
    else write(mesh, 'material', to);
    out.upgraded.push({ mesh, slot, from, to, kind });
    if (!touched.has(mesh)) touched.set(mesh, new Map());
    touched.get(mesh).set(slot, kind);
  }

  for (const [mesh, upgradedNow] of touched) {
    // While disabled the slots hold the game's materials, so look up this call's and any earlier ledger upgrades.
    const isArr = Array.isArray(mesh.material);
    const slots = isArr ? mesh.material : [mesh.material];
    const kindsNow = slots.map((m, i) => {
      if (upgradedNow.has(i)) return upgradedNow.get(i);
      const pending = ledger && typeof ledger.value === 'function'
        ? (isArr ? ledger.value(mesh.material, i) : ledger.value(mesh, 'material'))
        : null;
      return kitMaterials.get(pending || m);
    });
    if (kindsNow.every((k) => k === 'glass' || k === 'water')) write(mesh, 'castShadow', false);
    else if (kindsNow.includes('foliage')) write(mesh, 'castShadow', true);
    write(mesh, 'receiveShadow', true);
  }
  return out;
}
