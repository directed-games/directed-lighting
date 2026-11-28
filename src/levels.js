// Levels and actors: a level is static geometry merged into one set of shadow and depth proxies that
// can be unloaded again; an actor is anything that moves, never merged, with a contact-shadow footprint.
import * as THREE from 'three/webgpu';
import { mergeStillShadows, mergeStillDepth, SHADOW_ONLY } from './shadows.js';

const box = new THREE.Box3(), size = new THREE.Vector3(), centre = new THREE.Vector3();

/** True when `object` is `ancestor` or sits under it. */
function isUnder(object, ancestor) {
  for (let o = object; o; o = o.parent) if (o === ancestor) return true;
  return false;
}

/** The meshes in `object`'s subtree. */
function meshesOf(object) {
  const out = [];
  object.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
}

/**
 * Tracks levels (`addLevel(root)`, where root is an Object3D or a list of meshes) and actors.
 * `sun` is the light (or a function returning it) the shadow proxies must be visible to.
 * With `ledger`, every write to the game's meshes and lights goes through it; `owned` receives each proxy.
 * `prepare(mesh)` runs on a level's meshes before merging (the rig's auto-shadow flags).
 */
export function createLevels({
  scene,
  sun = null,
  occlusionScene = null,
  quality = {},
  contact = null,
  ledger = null,
  owned = null,
  prepare = null,
}) {
  const levels = [], actors = [];
  const built = new Map(); // root -> { shadow, depth, casters: [{ mesh, castShadow, had, mergedShadow }] }
  const write = (target, key, value) => {
    if (ledger) ledger.set(target, key, value);
    else target[key] = value;
  };
  const roots = (root) => (Array.isArray(root) ? root : [root]);
  const contains = (root, object) => roots(root).some((r) => isUnder(object, r));
  const footprints = contact ? contact.group('directed-lighting-actors') : null;

  function actorMeshes() {
    const set = new Set();
    for (const a of actors) a.traverse((o) => { if (o.isMesh) set.add(o); });
    return set;
  }

  function build(root) {
    const skip = actorMeshes(), meshes = [];
    for (const r of roots(root)) {
      r.traverse((o) => {
        if (!o.isMesh || skip.has(o) || o.userData.shadowProxy || (owned && owned.has(o))) return;
        meshes.push(o);
      });
    }
    if (prepare) for (const m of meshes) prepare(m);
    const before = new Map(meshes.map((m) => [m, {
      castShadow: m.castShadow,
      had: Object.prototype.hasOwnProperty.call(m.userData, 'mergedShadow'),
      mergedShadow: m.userData.mergedShadow,
    }]));
    const light = typeof sun === 'function' ? sun() : sun;
    const result = mergeStillShadows(scene, meshes, light, { ledger });
    const depth = occlusionScene && (quality.ao || quality.reflect) ? mergeStillDepth(occlusionScene, meshes).proxies : [];
    if (owned) for (const p of [...result.proxies, ...depth]) p.traverse((o) => owned.add(o));
    built.set(root, {
      shadow: result.proxies,
      depth,
      meshes,
      casters: result.casters.map((mesh) => ({ mesh, ...before.get(mesh) })),
    });
  }

  // `unload`: the level is gone for good, so its meshes leave the ledger (else it keeps them alive and
  // every reapply writes into them). A rebuild keeps the records, since the same meshes merge again.
  function teardown(root, { unload = false } = {}) {
    const level = built.get(root);
    if (!level) return;
    for (const p of [...level.shadow, ...level.depth]) {
      p.removeFromParent();
      p.geometry.dispose();
      p.material.dispose();
      if (owned) owned.delete(p);
    }
    for (const { mesh, castShadow, had, mergedShadow } of level.casters) {
      if (!unload || !ledger) {
        write(mesh, 'castShadow', castShadow);
        write(mesh.userData, 'mergedShadow', mergedShadow);
        if (!had) delete mesh.userData.mergedShadow;
        continue;
      }
      // While the ledger is reverted the mesh already shows the game's values: leave them. Otherwise
      // put back the values from just before the merge. Either way, forget it afterwards.
      if (mesh.userData.mergedShadow === true) {
        mesh.castShadow = castShadow;
        mesh.userData.mergedShadow = mergedShadow;
      }
      if (!had) delete mesh.userData.mergedShadow;
    }
    built.delete(root);
    if (unload && ledger) {
      // A mesh another level still holds (overlapping roots) keeps its records. Forget only the shadow
      // merge keys this level owns so adoptMaterials swaps and receiveShadow still revert cleanly.
      const kept = new Set();
      for (const other of built.values()) for (const m of other.meshes) kept.add(m);
      for (const mesh of level.meshes) {
        if (kept.has(mesh)) continue;
        ledger.forget(mesh, 'castShadow');
        ledger.forget(mesh.userData, 'mergedShadow');
      }
    }
  }

  function rebuild(root) { teardown(root); build(root); }

  return {
    levels,
    actors,

    addLevel(root) {
      if (!root || !(Array.isArray(root) || root.traverse)) {
        throw new Error(`addLevel: expected an Object3D or an array of meshes, got ${String(root)}. Cause: the level root is missing or not loaded yet. Fix: pass the loaded root, e.g. rig.addLevel(gltf.scene).`);
      }
      if (levels.includes(root)) { rebuild(root); return; }
      levels.push(root);
      build(root);
    },

    removeLevel(root) {
      const i = levels.indexOf(root);
      if (i === -1) return;
      teardown(root, { unload: true });
      levels.splice(i, 1);
    },

    addActor(object) {
      if (!object || !object.traverse) {
        throw new Error(`addActor: expected an Object3D, got ${String(object)}. Cause: the actor is missing or not loaded yet. Fix: pass the moving object itself, e.g. rig.addActor(crate).`);
      }
      if (actors.includes(object)) return;
      actors.push(object);
      for (const root of levels) {
        if (built.get(root).meshes.some((mesh) => isUnder(mesh, object))) rebuild(root);
      }
    },

    removeActor(object) {
      const i = actors.indexOf(object);
      if (i === -1) return;
      actors.splice(i, 1);
      const meshes = meshesOf(object);
      for (const root of levels) if (meshes.some((m) => contains(root, m))) rebuild(root);
    },

    /** Shows existing shadow proxies to `light` (a sun adopted after levels were merged). */
    showTo(light) {
      if (!light || !light.shadow || ![...built.values()].some((l) => l.shadow.length)) return;
      const layers = light.shadow.camera.layers, mask = layers.mask | 1 | (1 << SHADOW_ONLY);
      if (layers.mask !== mask) write(layers, 'mask', mask);
    },

    /** Writes one contact-shadow footprint per visible actor from its world bounding box. */
    update() {
      if (!footprints) return;
      footprints.begin();
      for (const a of actors) {
        if (!a.visible) continue;
        box.setFromObject(a);
        if (box.isEmpty()) continue;
        box.getSize(size); box.getCenter(centre);
        footprints.add(centre.x, box.min.y, centre.z, Math.max(size.x, size.z) / 2);
      }
    },

    dispose() {
      for (const root of levels) teardown(root, { unload: true });
      levels.length = 0;
      actors.length = 0;
    },
  };
}
