// rig.check(): a read-only integration report. Each item is pass, warn or fail, with a fix an agent can
// apply as written. Nothing here writes to the scene, the game's objects or the ledger.
import * as THREE from 'three/webgpu';
import { inspectMaterials } from './diagnostics.js';

const nameOf = (o) => `"${o.name || o.uuid}"`;
const list = (items, max = 5) => {
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
};
const pass = (id, message, fix = null) => ({ id, status: 'pass', message, fix });
const flag = (id, status, message, fix) => ({ id, status, message, fix });

// True when `o` and every ancestor are visible.
function shown(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

function materialsOf(mesh) {
  return (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean);
}

function checkSkyRadius(rig) {
  const radius = rig.sky.radius, far = rig.camera.far;
  if (radius <= 0.95 * far) return pass('sky-radius', `The sky dome (radius ${round(radius)}) fits inside camera.far (${round(far)}).`);
  return flag('sky-radius', 'fail',
    `The sky dome (radius ${round(radius)}) reaches past 95% of camera.far (${round(far)}), so the far plane clips the sky.`,
    `Set camera.far to at least ${Math.ceil(radius / 0.9)} (sky radius ${round(radius)} / 0.9) and call camera.updateProjectionMatrix(), or call rig.sky.setRadius(${round(0.9 * far)}) (0.9 * camera.far).`);
}

function checkEnvironment(rig) {
  if (!rig.enabled) return pass('environment', 'The rig is disabled, so scene.environment is the game\'s and is not checked.');
  if (!rig.scene.environment) {
    return flag('environment', 'fail',
      'scene.environment is null while the rig is enabled, so materials get no image-based light.',
      'Set scene.environment = rig.env (the kit\'s sky environment), or assign your own environment texture to scene.environment.');
  }
  if (rig.respected.environment) return pass('environment', 'scene.environment is the game\'s own texture, which the kit left in place.');
  return pass('environment', 'scene.environment is set.');
}

function checkForeignLightsNode(rig) {
  const { scene, owned } = rig;
  const gameLights = [];
  scene.traverse((o) => {
    // Adopted lights read 0 and are drawn by the kit's pools, so a lightsNode may leave them out.
    if (o.isLight && !owned.has(o) && shown(o) && !rig.isAdopted(o)) gameLights.push(o);
  });
  const bad = new Map();
  scene.traverse((o) => {
    if (!o.isMesh || owned.has(o)) return;
    for (const m of materialsOf(o)) {
      if (!m.lightsNode || bad.has(m) || (m.userData.directedLighting && m.userData.directedLighting.kitMaterial)) continue;
      const has = new Set(typeof m.lightsNode.getLights === 'function' ? m.lightsNode.getLights() : []);
      const missing = gameLights.filter((l) => !has.has(l));
      if (missing.length) bad.set(m, missing);
    }
  });
  if (!bad.size) return pass('foreign-lights-node', 'No game material has a lightsNode that leaves out a visible game light.');
  const [first, missing] = bad.entries().next().value;
  const names = [...bad.keys()].map(nameOf);
  return flag('foreign-lights-node', 'fail',
    `Material(s) ${list(names)} set a lightsNode that leaves out visible scene light(s) such as ${list(missing.map(nameOf), 3)}, so those lights do not reach them.`,
    `Set material.lightsNode = null on ${list(names)} so they use the scene's lights, or rebuild it with every visible light, e.g. ${nameOf(first)}.lightsNode = lights([...all visible lights]).`);
}

function checkActorMerged(rig) {
  const merged = [];
  for (const actor of rig.actors) {
    actor.traverse((o) => { if (o.isMesh && o.userData.mergedShadow) merged.push({ actor, mesh: o }); });
  }
  if (!merged.length) return pass('actor-merged', 'No actor mesh is in a merged level shadow.');
  const { actor, mesh } = merged[0];
  return flag('actor-merged', 'fail',
    `Actor mesh(es) ${list(merged.map((m) => nameOf(m.mesh)))} are in a merged level shadow, so their shadow stays where they were merged.`,
    `Call rig.removeLevel(root) on the level that holds ${nameOf(mesh)}, then rig.addActor(${nameOf(actor)}) and rig.addLevel(root) again; for meshes merged outside the kit, remove them from your own mergeStillShadows call.`);
}

function checkSamplerBudget(rig) {
  const report = inspectMaterials(rig.scene);
  const over = report.materials.filter((m) => m.status === 'over');
  const near = report.materials.filter((m) => m.status === 'warn');
  const label = (m) => `"${m.name}" (${m.estimatedSamplers})`;
  if (over.length) {
    return flag('sampler-budget', 'fail',
      `Material(s) ${list(over.map(label))} need more than ${report.limit} texture samplers, which WebGPU cannot bind, so they fail to compile.`,
      `Remove texture maps from ${list(over.map((m) => `"${m.name}"`))} (or pack them, e.g. roughness and metalness into one map) until each is at most ${report.limit}; check with rig.inspectMaterials().`);
  }
  if (near.length) {
    return flag('sampler-budget', 'warn',
      `Material(s) ${list(near.map(label))} are near the ${report.limit}-sampler limit, so adding a light shadow or map can break them.`,
      `Drop or pack a texture map on ${list(near.map((m) => `"${m.name}"`))} to keep each under ${report.warnAt} samplers; check with rig.inspectMaterials().`);
  }
  return pass('sampler-budget', `Every material is under ${report.warnAt} texture samplers.`);
}

function checkDuplicateSun(rig) {
  if (rig.sunMode !== 'add' || !rig.otherSuns.length) return pass('duplicate-sun', 'The scene has one sun.');
  return flag('duplicate-sun', 'warn',
    `sun: 'add' put the kit's sun beside the game's DirectionalLight ${list(rig.otherSuns.map(nameOf))}, so the scene has two suns and double shadows.`,
    `Pass sun: 'drive' to createDirectedLighting so the kit drives the game's sun, or remove ${list(rig.otherSuns.map(nameOf))} from the scene.`);
}

function checkFillDoubled(rig) {
  if (rig.sunMode !== 'add') return pass('fill-doubled', 'Fill lights are handled by the sun mode.');
  const full = [];
  rig.scene.traverse((o) => {
    if ((o.isAmbientLight || o.isHemisphereLight) && !rig.owned.has(o) && o.intensity > 0 && !rig.ledger.has(o, 'intensity')) full.push(o);
  });
  if (!full.length) return pass('fill-doubled', 'No game fill light is at full intensity beside the kit\'s environment.');
  return flag('fill-doubled', 'warn',
    `Fill light(s) ${list(full.map(nameOf))} stay at full intensity with sun: 'add', on top of the kit's sky environment, so shadows look flat.`,
    `Multiply the intensity of ${list(full.map(nameOf))} by the kit's fillScale (${rig.fillScale}), e.g. light.intensity *= ${rig.fillScale}, or pass sun: 'drive' so the kit dims them by fillScale.`);
}

function checkRenderLoop(rig) {
  const { update, render } = rig.calls;
  if (rig.postMode !== 'kit' || !rig.enabled || update < 60 || render > 0) {
    return pass('render-loop', rig.postMode === 'kit' ? `rig.update() ran ${update} time(s) and rig.render() ${render}.` : `post: '${rig.postMode}' renders through the game.`);
  }
  return flag('render-loop', 'fail',
    `rig.update() ran ${update} times but rig.render() never ran, so post: 'kit' draws nothing of the kit's frame.`,
    'Call rig.render() once per frame after rig.update(dt), in place of renderer.render(scene, camera); or pass post: \'none\' to keep your own renderer.render().');
}

function checkWorldScale(rig) {
  const box = new THREE.Box3(), part = new THREE.Box3();
  rig.scene.traverse((o) => {
    if (!o.isMesh || rig.owned.has(o) || !o.geometry || !o.geometry.attributes.position) return;
    // A fresh box, so a missing geometry.boundingBox is not computed (and written) here.
    if (o.geometry.boundingBox) part.copy(o.geometry.boundingBox);
    else part.setFromBufferAttribute(o.geometry.attributes.position);
    box.union(part.applyMatrix4(o.matrixWorld));
  });
  if (box.isEmpty()) return pass('world-scale', 'The scene has no game meshes to measure.');
  const size = box.getSize(new THREE.Vector3());
  const extent = Math.max(size.x, size.y, size.z);
  const limit = 2000 * rig.worldScale;
  if (extent <= limit) return pass('world-scale', `The game scene spans ${round(extent)} units, which fits worldScale ${rig.worldScale}.`);
  return flag('world-scale', 'warn',
    `The game scene spans ${round(extent)} units, over ${round(limit)} (2000 * worldScale ${rig.worldScale}), so it may be modelled in centimetres and the fog, shadows and sky would be 100 times too small.`,
    'If the scene is in centimetres, pass worldScale: 100 to createDirectedLighting (scene units per metre); otherwise ignore this.');
}

function checkPools(rig) {
  const skipped = new Map();
  for (const { light, reason } of rig.adoptionSkips) if (reason === 'pool full') skipped.set(light, light.isSpotLight ? 'spot' : 'point');
  if (!skipped.size) return pass('pools', 'adoptLights has skipped no light for a full pool.');
  const count = { point: 0, spot: 0 };
  for (const kind of skipped.values()) count[kind]++;
  const need = [];
  if (count.point) need.push(`point: ${rig.pools.point.length + count.point}`);
  if (count.spot) need.push(`spot: ${rig.pools.spot.length + count.spot}`);
  return flag('pools', 'warn',
    `adoptLights skipped ${skipped.size} light(s) because the pools were full (${rig.pools.point.length} point, ${rig.pools.spot.length} spot), so they stay dark.`,
    `Pass pools: { ${need.join(', ')} } to createDirectedLighting, or release lights you no longer need with rig.releaseLights.`);
}

function checkTakeover(rig) {
  const used = ['adoptLights', 'adoptMaterials', 'addLevel', 'addActor'].filter((k) => rig.calls[k] > 0);
  return pass('takeover', `Take-over calls used: ${used.length ? used.join(', ') : 'none (adoptLights, adoptMaterials, addLevel and addActor never ran)'}.`);
}

function checkLevels(rig) {
  const overhaul = rig.overhaul;
  if (!overhaul) return pass('levels', 'overhaul off');
  const names = overhaul.levels.map(nameOf);
  if (!names.length) return pass('levels', 'overhaul made no levels.');
  return pass('levels',
    `overhaul made these levels (merged static shadows): ${list(names, 10)}.`,
    'If any of them moves, list it in overhaul: { actors: [object] } or call rig.addActor(object) so it leaves the merge.');
}

const round = (v) => Math.round(v * 100) / 100;

/** Runs every integration check on `rig` (read-only) and returns `{ ok, items }`; ok is false only when an item fails. */
export function runChecks(rig) {
  const items = [
    checkSkyRadius(rig),
    checkEnvironment(rig),
    checkForeignLightsNode(rig),
    checkActorMerged(rig),
    checkSamplerBudget(rig),
    checkDuplicateSun(rig),
    checkFillDoubled(rig),
    checkRenderLoop(rig),
    checkWorldScale(rig),
    checkPools(rig),
    checkTakeover(rig),
    checkLevels(rig),
  ];
  return { ok: items.every((i) => i.status !== 'fail'), items };
}
