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

// Every scene pass target is a half-float RGBA texture: 8 bytes per sample.
const BYTES_PER_TARGET = 8;

/** Colour attachment bytes per sample the kit's scene pass writes, or 0 when the kit renders no frame. */
function sceneAttachmentBytes(rig) {
  const scenePass = rig.post && rig.post.scenePass;
  if (!scenePass) return 0;
  const mrt = typeof scenePass.getMRT === 'function' ? scenePass.getMRT() : null;
  const targets = mrt && mrt.outputNodes ? Object.keys(mrt.outputNodes).length : 1;
  return targets * BYTES_PER_TARGET;
}

function checkRenderer(rig) {
  const { renderer } = rig;
  const fixLimits = 'Create the renderer with createRenderer() from directed-lighting, or pass requiredLimits: await queryAdapterLimits(undefined, \'high-performance\') together with powerPreference: \'high-performance\' to new THREE.WebGPURenderer({ ... }) before renderer.init().';
  if (rig.sunSource !== 'none' && !(renderer.shadowMap && renderer.shadowMap.enabled)) {
    return flag('renderer', 'fail',
      `renderer.shadowMap.enabled is false, so the kit's sun (${rig.sunSource === 'game' ? 'the game\'s driven DirectionalLight' : 'its own DirectionalLight'}) casts no shadows on anything.`,
      'Set renderer.shadowMap.enabled = true where the game creates its renderer, before the first render, or create the renderer with createRenderer() from directed-lighting.');
  }
  // Only a real WebGPU device can be read; in Node or with a stub renderer the limits part passes.
  const device = renderer.backend && renderer.backend.device;
  const limit = device && device.limits ? device.limits.maxColorAttachmentBytesPerSample : undefined;
  const need = rig.postMode === 'kit' ? sceneAttachmentBytes(rig) : 0;
  if (typeof limit === 'number' && need > limit) {
    return flag('renderer', 'fail',
      `The kit's scene pass writes ${need / BYTES_PER_TARGET} colour targets (${need} bytes per sample), over this device's maxColorAttachmentBytesPerSample of ${limit}, so WebGPU rejects the kit's render pipeline (console errors, no kit frame).`,
      fixLimits);
  }
  const shadows = rig.sunSource === 'none' ? 'No kit sun, so shadow maps are not needed' : 'renderer.shadowMap.enabled is true';
  const limits = typeof limit !== 'number' ? 'the device limits are not readable here' : (need ? `the scene pass (${need} bytes per sample) fits maxColorAttachmentBytesPerSample ${limit}` : 'the kit renders no scene pass of its own');
  return pass('renderer', `${shadows}; ${limits}.`);
}

function checkSkyRadius(rig) {
  if (!rig.enabled) return pass('sky-radius', 'The rig is disabled, so the sky dome is hidden and is not checked.');
  const radius = rig.sky.radius, far = rig.camera.far;
  // The dome's far side is radius + offset from the camera. Read from matrixWorld, so nothing is updated here.
  const eye = new THREE.Vector3().setFromMatrixPosition(rig.camera.matrixWorld);
  const offset = eye.distanceTo(rig.sky.dome.position);
  const reach = radius + offset;
  if (reach <= 0.95 * far) return pass('sky-radius', `The sky dome (radius ${round(radius)}, centred ${round(offset)} from the camera) fits inside camera.far (${round(far)}).`);
  if (radius <= 0.95 * far) {
    return flag('sky-radius', 'fail',
      `The sky dome is centred ${round(offset)} units from the camera, so its far side (${round(reach)}) reaches past 95% of camera.far (${round(far)}) and the far plane clips the sky.`,
      'Call rig.update(dt) once per frame, after the camera moves and before rendering; it centres the sky on the camera.');
  }
  return flag('sky-radius', 'fail',
    `The sky dome (radius ${round(radius)}) reaches past 95% of camera.far (${round(far)}), so the far plane clips the sky.`,
    `Set camera.far to at least ${Math.ceil(reach / 0.9)} ((sky radius ${round(radius)} + camera offset ${round(offset)}) / 0.9) and call camera.updateProjectionMatrix(), or call rig.sky.setRadius(${round(Math.max(0, 0.9 * far - offset))}) (0.9 * camera.far - camera offset).`);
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
    // Adopted lights read 0 while enabled and are drawn by the kit's pools, so a lightsNode may leave them out.
    if (o.isLight && !owned.has(o) && shown(o) && !(rig.enabled && rig.isAdopted(o))) gameLights.push(o);
  });
  const bad = new Map(), seen = new Set();
  scene.traverse((o) => {
    if (!o.isMesh || owned.has(o)) return;
    for (const m of materialsOf(o)) {
      if (seen.has(m)) continue;
      seen.add(m);
      // No lightsNode, a lightsNode this check cannot read, or a kit material: nothing to judge.
      if (!m.lightsNode || typeof m.lightsNode.getLights !== 'function') continue;
      if (m.userData.directedLighting && m.userData.directedLighting.kitMaterial) continue;
      const has = new Set(m.lightsNode.getLights());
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

// True when `light` gives light now: positive intensity, visible with every ancestor, and in `scene`.
function lit(light, scene) {
  return light.intensity > 0 && shown(light) && inScene(light, scene);
}

function checkDuplicateSun(rig) {
  const others = rig.otherSuns.filter((l) => lit(l, rig.scene));
  if (rig.sunMode === 'none' || !others.length) return pass('duplicate-sun', 'The scene has one sun.');
  const names = list(others.map(nameOf));
  if (rig.sunMode === 'add') {
    return flag('duplicate-sun', 'warn',
      `sun: 'add' put the kit's sun beside the game's DirectionalLight ${names}, so the scene has two suns and double shadows.`,
      `Pass sun: 'drive' to createDirectedLighting so the kit drives the game's sun, or remove ${names} from the scene.`);
  }
  const driven = rig.sunSource === 'game' ? ` "${rig.sky.sun.name || rig.sky.sun.uuid}"` : ' (the kit\'s own sun)';
  return flag('duplicate-sun', 'warn',
    `sun: 'drive' drives${driven} as the sun; the game's other DirectionalLight(s) ${names} still light the scene as they are, so their light and shadows add to the sun's.`,
    `If ${names} are extra suns left over, remove them from the scene or set their intensity = 0; if they are deliberate (a rim or fill light), keep them and leave this warning.`);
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
    `Pass sun: 'drive' so the kit dims fill lights to fillScale (${rig.fillScale}) and restores them on setEnabled(false); or keep sun: 'add' and leave this warning — do not scale the light by hand.`);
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
  const ws = rig.worldScale;
  // Already scaled up: never tell the agent to pass worldScale: 100 again; give it the same height test.
  const fix = ws >= 100
    ? `worldScale is already ${ws}. Measure a character or door: about ${round(2 * ws)} units tall means worldScale ${ws} is right and this warning can be left; otherwise pass worldScale equal to that height / 2 (scene units per metre).`
    : 'Measure a character or door: about 2 units tall means metres (leave worldScale at 1 and leave this warning); about 200 units means centimetres (pass worldScale: 100 to createDirectedLighting).';
  return flag('world-scale', 'warn',
    `The game scene spans ${round(extent)} units, over ${round(limit)} (2000 * worldScale ${ws}), so it may be modelled in smaller units and the fog, shadows and sky would be too small.`,
    fix);
}

// True when `o` is still attached under `scene`.
function inScene(o, scene) {
  for (let p = o; p; p = p.parent) if (p === scene) return true;
  return false;
}

function checkPools(rig) {
  const skipped = new Map();
  // Only lights still waiting: a skipped light adopted later, or removed from the scene, no longer counts.
  for (const { light, reason } of rig.adoptionSkips) {
    if (reason !== 'pool full' || rig.isAdopted(light) || !inScene(light, rig.scene)) continue;
    skipped.set(light, light.isSpotLight ? 'spot' : 'point');
  }
  if (!skipped.size) return pass('pools', 'No light is waiting for a slot in a full pool.');
  const count = { point: 0, spot: 0 };
  for (const kind of skipped.values()) count[kind]++;
  const need = [];
  if (count.point) need.push(`point: ${rig.pools.point.length + count.point}`);
  if (count.spot) need.push(`spot: ${rig.pools.spot.length + count.spot}`);
  return flag('pools', 'warn',
    `adoptLights skipped ${skipped.size} light(s) because the pools were full (${rig.pools.point.length} point, ${rig.pools.spot.length} spot), so they still light the scene as ordinary scene lights, outside the kit's pools (each one costs shader work in every lit material).`,
    `Pass pools: { ${need.join(', ')} } to createDirectedLighting, or release lights you no longer need with rig.releaseLights; then call rig.adoptLights([...skipped]) with the skipped light(s) ${list([...skipped.keys()].map(nameOf), 10)}, e.g. rig.adoptLights(rig.adoptionSkips.filter((s) => s.reason === 'pool full').map((s) => s.light)).`);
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
    checkRenderer(rig),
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
