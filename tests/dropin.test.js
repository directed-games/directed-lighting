import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { float, vec4, lights } from 'three/tsl';
import { createLedger } from '../src/ledger.js';
import { SHADOW_ONLY } from '../src/shadows.js';
import { isLightingConsoleError } from '../bin/directed-lighting.mjs';
import { makeTestRig } from './helpers/rig.js';

describe('ledger', () => {
  it('records the original once and reverts and reapplies it', () => {
    const l = createLedger(), o = { a: 1 };
    l.set(o, 'a', 2); l.set(o, 'a', 3);
    expect(o.a).toBe(3); expect(l.original(o, 'a')).toBe(1);
    l.revert(); expect(o.a).toBe(1);
    l.reapply(); expect(o.a).toBe(3);
  });
  it('runs custom entries in both directions', () => {
    const l = createLedger(), calls = [];
    l.add({ apply: () => calls.push('apply'), revert: () => calls.push('revert') });
    l.revert(); l.reapply();
    expect(calls).toEqual(['apply', 'revert', 'apply']);
  });
  it('forgets a target without restoring it', () => {
    const l = createLedger(), o = { a: 1, b: 1 };
    l.set(o, 'a', 2); l.set(o, 'b', 2); l.forget(o);
    expect(o).toEqual({ a: 2, b: 2 });
    expect(l.has(o, 'a')).toBe(false);
    l.revert(); l.reapply();
    expect(o).toEqual({ a: 2, b: 2 });
  });
  it('forgets a single key while leaving other keys intact', () => {
    const l = createLedger(), o = { a: 1, b: 1 };
    l.set(o, 'a', 2); l.set(o, 'b', 2);
    l.forget(o, 'a');
    expect(l.has(o, 'a')).toBe(false);
    expect(l.has(o, 'b')).toBe(true);
    l.revert();
    expect(o).toEqual({ a: 2, b: 1 });
  });
  it('restores original values and custom entries on restore(target) before forgetting', () => {
    const l = createLedger(), o = { a: 1, b: 'orig' }, calls = [];
    l.set(o, 'a', 2); l.set(o, 'b', 'kit');
    l.add({ target: o, apply: () => calls.push('apply'), revert: () => calls.push('revert') });
    l.restore(o);
    expect(o).toEqual({ a: 1, b: 'orig' });
    expect(l.has(o, 'a')).toBe(false);
    expect(calls).toEqual(['apply', 'revert']);
    l.reapply();
    expect(o).toEqual({ a: 1, b: 'orig' });
    expect(calls).toEqual(['apply', 'revert']);
  });
});

describe('test rig', () => {
  it('builds a full rig in Node with an injected environment', () => {
    const { rig } = makeTestRig();
    rig.update(1 / 60);
    expect(rig.env.isTexture).toBe(true);
    expect(rig.sky.environment(true)).toBe(rig.env);
  });
});

describe('sky fits the camera', () => {
  it('fits the sky inside a near camera far plane', () => {
    const { rig } = makeTestRig({ far: 1000 });
    expect(rig.sky.radius).toBeCloseTo(900);
    expect(rig.sky.dome.scale.x).toBeCloseTo(900 / 5000);
    expect(rig.sky.starfield.uniforms.scale.value).toBeCloseTo(900 / 5000);
  });
  it('follows camera.far changes on the next update', () => {
    const { rig, camera } = makeTestRig({ far: 1000 });
    camera.far = 20000; camera.updateProjectionMatrix(); rig.update(1 / 60);
    expect(rig.sky.radius).toBe(5000);
    expect(rig.sky.dome.scale.x).toBe(1);
  });
  it('never writes camera.far', () => {
    const { rig, camera } = makeTestRig({ far: 1000 });
    rig.update(1 / 60);
    expect(camera.far).toBe(1000);
  });
  it('centres the dome and starfield on a camera far from the origin, and aims the sun shadow there', () => {
    const { rig, camera } = makeTestRig({ far: 1000 });
    camera.position.set(500, 20, -300);
    rig.update(1 / 60);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    expect(rig.sky.dome.position.distanceTo(eye)).toBeLessThan(1e-6);
    expect(rig.sky.starfield.uniforms.origin.value.distanceTo(eye)).toBeLessThan(1e-6);
    const aim = rig.sky.sun.target.getWorldPosition(new THREE.Vector3());
    expect(Math.hypot(aim.x - eye.x, aim.z - eye.z)).toBeLessThan(2);
    expect(rig.check().items.find((i) => i.id === 'sky-radius').status).toBe('pass');
  });
  it('keeps the dome on the camera when update gets a shadow target', () => {
    const { rig, camera } = makeTestRig({ far: 1000 });
    camera.position.set(500, 20, -300);
    const player = new THREE.Vector3(480, 0, -290);
    rig.update(1 / 60, { target: player });
    expect(rig.sky.dome.position.distanceTo(camera.position)).toBeLessThan(1e-6);
    const aim = rig.sky.sun.target.getWorldPosition(new THREE.Vector3());
    expect(Math.hypot(aim.x - player.x, aim.z - player.z)).toBeLessThan(2);
  });
  it('fails sky-radius when the camera moved away from the dome centre, and update() clears it', () => {
    const { rig, camera } = makeTestRig({ far: 1000 });
    rig.update(1 / 60);
    camera.position.set(500, 20, -300); camera.updateMatrixWorld();
    const i = rig.check().items.find((x) => x.id === 'sky-radius');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/rig\.update\(dt\)/);
    rig.update(1 / 60);
    expect(rig.check().items.find((x) => x.id === 'sky-radius').status).toBe('pass');
  });
});

describe("worldScale", () => {
  it("scales shadows, fog and contact shadows with worldScale", () => {
    const { rig } = makeTestRig({ worldScale: 100 });
    const base = makeTestRig().rig;
    expect(rig.sky.sun.shadow.camera.far).toBeCloseTo(base.sky.sun.shadow.camera.far * 100);
    expect(rig.sky.uniforms.density.value).toBeCloseTo(base.sky.uniforms.density.value / 100);
    expect(rig.contact.config.fadeHeight).toBeCloseTo(base.contact.config.fadeHeight * 100);
  });
});

describe('worldScale details', () => {
  it('scales reach, sun distance, lift and the CSM maxFar/margin', () => {
    const { rig } = makeTestRig({ worldScale: 100 });
    const base = makeTestRig().rig;
    expect(rig.sky.sun.shadow.camera.right).toBeCloseTo(base.sky.sun.shadow.camera.right * 100);
    const dist = (r) => r.sky.sun.position.distanceTo(r.sky.sun.target.position);
    expect(dist(rig)).toBeCloseTo(dist(base) * 100, 3);
    expect(rig.contact.config.lift).toBeCloseTo(base.contact.config.lift * 100, 5);
    const csm = rig.sky.sun.shadow.shadowNode, baseCsm = base.sky.sun.shadow.shadowNode;
    if (csm && baseCsm) {
      expect(csm.maxFar).toBeCloseTo(baseCsm.maxFar * 100);
      expect(csm.lightMargin).toBeCloseTo(baseCsm.lightMargin * 100);
    }
  });
  it('caps the dome at dome * worldScale or 0.9 * camera.far', () => {
    const wide = makeTestRig({ worldScale: 100, far: 1e7 });
    expect(wide.rig.sky.radius).toBeCloseTo(wide.rig.sky.atmosphere.dome * 100);
    const tight = makeTestRig({ worldScale: 100, far: 2000 });
    expect(tight.rig.sky.radius).toBeCloseTo(1800);
  });
  it('keeps the daylight hour cycle density divided by worldScale', () => {
    const { rig } = makeTestRig({ worldScale: 100 });
    const base = makeTestRig().rig;
    for (const h of [0, 8, 14.3, 17.7]) {
      rig.daylight.setHour(h, { refreshEnv: false });
      base.daylight.setHour(h, { refreshEnv: false });
      expect(rig.sky.uniforms.density.value).toBeCloseTo(base.sky.uniforms.density.value / 100, 8);
    }
  });
});

describe("worldScale haze cards", () => {
  it("scales haze card size with worldScale", () => {
    const widthOf = (opts) => {
      const { scene } = makeTestRig(opts);
      const dust = scene.getObjectByName("dust");
      return dust.children.find((c) => c.geometry && c.geometry.type === "PlaneGeometry").geometry.parameters.width;
    };
    expect(widthOf({ worldScale: 100 })).toBeCloseTo(widthOf({}) * 100);
  });
});

describe('coexist core', () => {
  it('sets scene.environment and keeps it for meshes added later', () => {
    const { rig, scene } = makeTestRig();
    expect(scene.environment).toBe(rig.env);
  });
  it('leaves a game environment and fog in place', () => {
    const scene = new THREE.Scene(), own = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    scene.environment = own; scene.fogNode = float(0.5);
    const { rig } = makeTestRig({ scene });
    expect(scene.environment).toBe(own);
    expect(rig.respected).toEqual({ environment: true, fog: true });
  });
  it('never hides the game\'s own lights from its materials', () => {
    const { rig, scene } = makeTestRig();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
    scene.add(mesh); rig.prepareGLTF(mesh);
    expect(mesh.material.lightsNode).toBeFalsy();
  });
  it('gives shadows to meshes added after creation, per slot, skipping transparent and kit-owned', () => {
    const { rig, scene } = makeTestRig();
    const multi = new THREE.Mesh(new THREE.BoxGeometry(), [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial({ transparent: true })]);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ transparent: true }));
    scene.add(multi, glass);
    for (let i = 0; i < 61; i++) rig.update(1 / 60);
    expect(multi.castShadow).toBe(true);
    expect(glass.castShadow).toBe(false);
    expect(rig.sky.dome.castShadow).toBe(false);
  });
  it('leaves a game classic scene.fog in place', () => {
    const scene = new THREE.Scene(), own = new THREE.Fog(0x888888, 1, 100);
    scene.fog = own;
    const { rig } = makeTestRig({ scene });
    expect(scene.fogNode).toBeFalsy();
    expect(scene.fog).toBe(own);
    expect(rig.respected.fog).toBe(true);
  });
  it('leaves envMap alone when the game set its own environment', () => {
    const scene = new THREE.Scene(), own = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    scene.environment = own;
    const { rig } = makeTestRig({ scene });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(mesh); rig.prepareGLTF(mesh);
    expect(mesh.material.envMap).toBe(null);
    expect(scene.environment).toBe(own);
  });
  it('does not merge anything into static shadow proxies without addLevel', () => {
    const { rig, scene } = makeTestRig();
    const crate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(crate); rig.prepareGLTF(crate); rig.update(1 / 60);
    expect(crate.userData.mergedShadow).toBeFalsy();
  });
});

describe('sun option', () => {
  it('drives the game\'s sun instead of adding a second one', () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2);
    gameSun.castShadow = true; const fill = new THREE.HemisphereLight('#fff', '#000', 1);
    scene.add(gameSun, fill);
    const { rig } = makeTestRig({ scene, sun: 'drive' });
    expect(rig.sky.sun).toBe(gameSun);
    expect(rig.sunSource).toBe('game');
    expect(scene.children.filter((o) => o.isDirectionalLight)).toHaveLength(1);
    expect(fill.intensity).toBeCloseTo(0.35);
  });
  it('adds its own sun and leaves the game\'s lights alone with sun: add', () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2);
    scene.add(gameSun);
    const { rig } = makeTestRig({ scene, sun: 'add' });
    expect(rig.sky.sun).not.toBe(gameSun);
    expect(gameSun.intensity).toBe(2);
    expect(rig.otherSuns).toEqual([gameSun]);
  });
  it('adds no sun with sun: none', () => {
    const { rig, scene } = makeTestRig({ sun: 'none' });
    expect(scene.children.some((o) => o.isDirectionalLight)).toBe(false);
    expect(rig.sunSource).toBe('none');
    expect(rig.sky.sun.castShadow).toBe(false);
  });
  it('adopts a game sun that appears after creation', () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    const late = new THREE.DirectionalLight('#fff', 3); scene.add(late);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 61; i++) rig.update(1 / 60);
    warn.mockRestore();
    expect(rig.sky.sun).toBe(late);
  });
  it('dims fills that arrive after creation once, on the scan', () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    const hemi = new THREE.HemisphereLight('#fff', '#000', 1);
    scene.add(new THREE.DirectionalLight('#fff', 2), hemi);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 122; i++) rig.update(1 / 60);
    warn.mockRestore();
    expect(hemi.intensity).toBeCloseTo(0.35);
    rig.ledger.revert();
    expect(hemi.intensity).toBe(1);
  });
  it('follows a root-level sun without updating the whole scene', () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2);
    const deep = new THREE.Object3D(); scene.add(gameSun, new THREE.Group().add(deep));
    const { rig } = makeTestRig({ scene });
    const sceneSpy = vi.spyOn(scene, 'updateMatrixWorld'), deepSpy = vi.spyOn(deep, 'updateMatrixWorld');
    rig.update(1 / 60, { target: new THREE.Vector3(5, 0, 5) });
    expect(sceneSpy).not.toHaveBeenCalled();
    expect(deepSpy).not.toHaveBeenCalled();
    scene.updateMatrixWorld(true);
    const dir = gameSun.getWorldPosition(new THREE.Vector3()).sub(gameSun.target.getWorldPosition(new THREE.Vector3())).normalize();
    expect(dir.distanceTo(rig.sky.sunDir.clone().normalize())).toBeLessThan(1e-3);
  });
  it('removes its own sun when it adopts a late game sun, and warns once naming it', () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    const kitSun = rig.sky.sun;
    expect(rig.sunSource).toBe('kit');
    const late = new THREE.DirectionalLight('#fff', 3); late.name = 'GameSun'; scene.add(late);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 122; i++) rig.update(1 / 60);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('GameSun');
    warn.mockRestore();
    expect(kitSun.parent).toBe(null);
    expect(rig.owned.has(kitSun)).toBe(false);
    let suns = 0; scene.traverse((o) => { if (o.isDirectionalLight) suns++; });
    expect(suns).toBe(1);
    expect(rig.sunSource).toBe('game');
    expect(late.castShadow).toBe(true);
    rig.daylight.setHour(12, { refreshEnv: false });
    expect(late.intensity).not.toBe(3);
  });
  it('picks the brightest shadow-casting game sun and lists the rest', () => {
    const scene = new THREE.Scene();
    const bright = new THREE.DirectionalLight('#fff', 9), caster = new THREE.DirectionalLight('#fff', 2);
    caster.castShadow = true; scene.add(bright, caster);
    const { rig } = makeTestRig({ scene });
    expect(rig.sky.sun).toBe(caster);
    expect(rig.otherSuns).toEqual([bright]);
  });
  it('uses fillScale on ambient and hemisphere fills', () => {
    const scene = new THREE.Scene(), amb = new THREE.AmbientLight('#fff', 2);
    scene.add(new THREE.DirectionalLight('#fff', 1), amb);
    makeTestRig({ scene, fillScale: 0.5 });
    expect(amb.intensity).toBeCloseTo(1);
  });
  it('puts the driven game sun back exactly on ledger.revert()', () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#336699', 2);
    gameSun.position.set(3, 4, 5); gameSun.target.position.set(1, 0, 1);
    const fill = new THREE.AmbientLight('#fff', 1);
    scene.add(gameSun, fill);
    const shadow = gameSun.shadow, cam = shadow.camera;
    const before = {
      colour: gameSun.color.getHex(), intensity: gameSun.intensity, castShadow: gameSun.castShadow,
      position: gameSun.position.clone(), targetPosition: gameSun.target.position.clone(),
      mapSize: shadow.mapSize.clone(), bounds: [cam.left, cam.right, cam.top, cam.bottom, cam.near, cam.far],
      bias: shadow.bias, normalBias: shadow.normalBias, radius: shadow.radius, shadowNode: shadow.shadowNode,
    };
    const { rig } = makeTestRig({ scene, preset: 'ultra' });
    for (let i = 0; i < 3; i++) rig.update(1 / 60, { target: new THREE.Vector3(40, 0, 40) });
    expect(gameSun.castShadow).toBe(true);
    expect(gameSun.target.parent).toBe(scene);
    const kitProjection = cam.projectionMatrix.clone();
    rig.ledger.revert();
    expect(cam.projectionMatrix.equals(kitProjection)).toBe(false);
    rig.ledger.reapply();
    expect(cam.projectionMatrix.equals(kitProjection)).toBe(true);
    expect(gameSun.target.parent).toBe(scene);
    rig.ledger.revert();
    expect(gameSun.color.getHex()).toBe(before.colour);
    expect(gameSun.intensity).toBe(before.intensity);
    expect(gameSun.castShadow).toBe(before.castShadow);
    expect(gameSun.position.equals(before.position)).toBe(true);
    expect(gameSun.target.position.equals(before.targetPosition)).toBe(true);
    expect(gameSun.target.parent).toBe(null);
    expect(shadow.mapSize.equals(before.mapSize)).toBe(true);
    expect([cam.left, cam.right, cam.top, cam.bottom, cam.near, cam.far]).toEqual(before.bounds);
    expect([shadow.bias, shadow.normalBias, shadow.radius, shadow.shadowNode]).toEqual([before.bias, before.normalBias, before.radius, before.shadowNode]);
    expect(fill.intensity).toBe(1);
  });
  it('leaves the game fill alone when the game keeps its own environment', () => {
    const scene = new THREE.Scene(), hemi = new THREE.HemisphereLight('#fff', '#000', 1);
    scene.environment = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    scene.add(new THREE.DirectionalLight('#fff', 1), hemi);
    const { rig } = makeTestRig({ scene, sun: 'drive' });
    expect(rig.respected.environment).toBe(true);
    expect(hemi.intensity).toBe(1);
  });
  it('places a driven sun inside a transformed group along sunDir in world space', () => {
    const scene = new THREE.Scene(), group = new THREE.Group(), gameSun = new THREE.DirectionalLight('#fff', 2);
    group.position.set(100, 0, 0); group.rotation.set(0.4, 1.1, -0.3);
    group.add(gameSun); scene.add(group);
    const { rig } = makeTestRig({ scene, sun: 'drive' });
    expect(rig.sky.sun).toBe(gameSun);
    rig.update(1 / 60, { target: new THREE.Vector3(12, 0, -7) });
    scene.updateMatrixWorld(true);
    const dir = gameSun.getWorldPosition(new THREE.Vector3()).sub(gameSun.target.getWorldPosition(new THREE.Vector3())).normalize();
    const want = rig.sky.sunDir.clone().normalize();
    expect(dir.distanceTo(want)).toBeLessThan(1e-3);
  });
  it('does not adopt a late intensity-0 or hidden directional light', () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    const dark = new THREE.DirectionalLight('#fff', 0), hidden = new THREE.Group(), off = new THREE.DirectionalLight('#fff', 4);
    hidden.visible = false; hidden.add(off); scene.add(dark, hidden);
    for (let i = 0; i < 61; i++) rig.update(1 / 60);
    expect(rig.sky.sun).not.toBe(dark);
    expect(rig.sky.sun).not.toBe(off);
    expect(rig.sunSource).toBe('kit');
  });
  it('rejects an unknown sun mode with the fix', () => {
    expect(() => makeTestRig({ sun: 'both' })).toThrow(/sun: 'drive'/);
  });
});

describe('levels and actors', () => {
  const countShadowProxies = (scene) => {
    let n = 0;
    scene.traverse((o) => { if (o.userData.shadowProxy) n++; });
    return n;
  };
  const box = () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());

  it('merges a level and unloads it with no stale proxies', () => {
    const { rig, scene } = makeTestRig();
    const room = new THREE.Group(); room.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    scene.add(room);
    const proxiesBefore = countShadowProxies(scene);
    rig.addLevel(room);
    expect(countShadowProxies(scene)).toBe(proxiesBefore + 1);
    rig.removeLevel(room);
    expect(countShadowProxies(scene)).toBe(proxiesBefore);
    expect(room.children[0].castShadow).toBe(true);
    rig.addLevel(room); rig.removeLevel(room);
    expect(countShadowProxies(scene)).toBe(proxiesBefore);
  });
  it('keeps actors out of static merges, even if their level was added first', () => {
    const { rig, scene } = makeTestRig();
    const room = new THREE.Group(), door = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    room.add(door); scene.add(room);
    rig.addLevel(room); rig.addActor(door);
    expect(door.castShadow).toBe(true);
    expect(door.userData.mergedShadow).toBeFalsy();
  });
  it('restores a game castShadow of false after removeLevel', () => {
    const { rig, scene } = makeTestRig({ autoShadows: false });
    const room = new THREE.Group(), wall = box(), decal = box();
    wall.castShadow = true; decal.castShadow = false;
    room.add(wall, decal); scene.add(room);
    rig.addLevel(room);
    expect(wall.castShadow).toBe(false);
    expect(wall.userData.mergedShadow).toBe(true);
    rig.removeLevel(room);
    expect(wall.castShadow).toBe(true);
    expect(decal.castShadow).toBe(false);
    expect('mergedShadow' in wall.userData).toBe(false);
    expect('mergedShadow' in decal.userData).toBe(false);
  });
  it('puts merged flags back through the ledger and owns every proxy', () => {
    const { rig, scene } = makeTestRig({ autoShadows: false });
    const room = new THREE.Group(), wall = box();
    wall.castShadow = true; room.add(wall); scene.add(room);
    rig.addLevel(room);
    scene.traverse((o) => { if (o.userData.shadowProxy) expect(rig.owned.has(o)).toBe(true); });
    rig.ledger.revert();
    expect(wall.castShadow).toBe(true);
    expect(wall.userData.mergedShadow).toBeFalsy();
    rig.ledger.reapply();
    expect(wall.castShadow).toBe(false);
  });
  it('excludes actors from levels added later and rebuilds a level when an actor leaves', () => {
    const { rig, scene } = makeTestRig({ autoShadows: false });
    const room = new THREE.Group(), wall = box(), crate = box();
    wall.castShadow = crate.castShadow = true;
    room.add(wall, crate); scene.add(room);
    rig.addActor(crate); rig.addLevel(room);
    expect(crate.castShadow).toBe(true);
    expect(wall.castShadow).toBe(false);
    expect(rig.levels).toEqual([room]);
    expect(rig.actors).toEqual([crate]);
    const before = countShadowProxies(scene);
    rig.removeActor(crate);
    expect(rig.actors).toEqual([]);
    expect(crate.userData.mergedShadow).toBe(true);
    expect(countShadowProxies(scene)).toBe(before);
  });
  it('builds owned depth proxies per level when AO is on and removes them with the level', () => {
    const { rig, scene } = makeTestRig({ preset: 'high' });
    expect(rig.quality.ao).toBeTruthy();
    const room = new THREE.Group(); room.add(box()); scene.add(room);
    const count = () => rig.occlusionScene.children.length;
    const start = count();
    rig.addLevel(room);
    expect(count()).toBe(start + 1);
    rig.occlusionScene.traverse((o) => { if (o.name === 'occlusion-proxy') expect(rig.owned.has(o)).toBe(true); });
    rig.removeLevel(room);
    expect(count()).toBe(start);
  });
  it('builds no depth proxies when neither AO nor reflections need them', () => {
    const { rig, scene } = makeTestRig({ preset: 'low' });
    expect(rig.quality.ao || rig.quality.reflect).toBeFalsy();
    const room = new THREE.Group(); room.add(box()); scene.add(room);
    const start = rig.occlusionScene.children.length;
    rig.addLevel(room);
    expect(rig.occlusionScene.children.length).toBe(start);
  });
  it('takes an actor out of the depth merge even when it casts no shadow', () => {
    const { rig, scene } = makeTestRig({ preset: 'high', autoShadows: false });
    const room = new THREE.Group(), wall = box(), cart = box();
    wall.castShadow = true; cart.castShadow = false;
    room.add(wall, cart); scene.add(room);
    const depthVerts = () => {
      let n = 0;
      rig.occlusionScene.traverse((o) => { if (o.name === 'occlusion-proxy') n += o.geometry.attributes.position.count; });
      return n;
    };
    rig.addLevel(room);
    const merged = depthVerts();
    rig.addActor(cart);
    expect(depthVerts()).toBe(merged - cart.geometry.attributes.position.count);
  });
  it('forgets unloaded meshes in the ledger', () => {
    const { rig, scene } = makeTestRig();
    const room = new THREE.Group(), wall = box(); room.add(wall); scene.add(room);
    rig.addLevel(room); rig.removeLevel(room);
    expect(rig.ledger.has(wall, 'castShadow')).toBe(false);
    expect(rig.ledger.has(wall.userData, 'mergedShadow')).toBe(false);
    wall.castShadow = false;
    rig.ledger.revert(); rig.ledger.reapply();
    expect(wall.castShadow).toBe(false);
  });
  it('unloads a level while reverted and leaves the game value after reapply', () => {
    const { rig, scene } = makeTestRig();
    const room = new THREE.Group(), wall = box(); room.add(wall); scene.add(room);
    const proxies = countShadowProxies(scene);
    rig.addLevel(room);
    rig.ledger.revert();
    rig.removeLevel(room);
    rig.ledger.reapply();
    expect(countShadowProxies(scene)).toBe(proxies);
    expect(wall.castShadow).toBe(false);
    expect('mergedShadow' in wall.userData).toBe(false);
  });
  it('gives each actor a contact-shadow footprint from its world bounds', () => {
    const { rig, scene } = makeTestRig();
    const crate = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 4), new THREE.MeshStandardMaterial());
    crate.position.set(3, 0.5, -1); scene.add(crate);
    rig.addActor(crate); rig.update(1 / 60);
    expect(rig.contact.mesh.count).toBe(1);
    rig.removeActor(crate); rig.update(1 / 60);
    expect(rig.contact.mesh.count).toBe(0);
  });
  it('shows level proxies to a game sun adopted after the merge', () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const room = new THREE.Group(); room.add(box()); scene.add(room);
    rig.addLevel(room);
    const late = new THREE.DirectionalLight('#fff', 3); late.castShadow = true; scene.add(late);
    rig.update(1 / 60);
    expect(rig.sky.sun).toBe(late);
    expect(late.shadow.camera.layers.isEnabled(SHADOW_ONLY)).toBe(true);
    warn.mockRestore();
  });
  it('keeps registerStatic as an addLevel alias that warns once', () => {
    const { rig, scene } = makeTestRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = box(), b = box(); scene.add(a, b);
    rig.registerStatic([a]); rig.registerStatic([b]);
    expect(warn.mock.calls.filter(([m]) => /registerStatic is renamed addLevel/.test(m)).length).toBe(1);
    expect(a.userData.mergedShadow).toBe(true);
    warn.mockRestore();
  });
});

describe('post option', () => {
  it('leaves renderer tone mapping alone with post: none', () => {
    const { rig, renderer } = makeTestRig({ post: 'none', rendererToneMapping: THREE.NeutralToneMapping, rendererExposure: 0.8 });
    for (let i = 0; i < 5; i++) rig.update(1 / 60);
    expect(renderer.toneMapping).toBe(THREE.NeutralToneMapping);
    expect(renderer.toneMappingExposure).toBe(0.8);
  });
  it('returns an output node with post: node and refuses rig.render()', () => {
    const { rig } = makeTestRig({ post: 'node' });
    expect(rig.post).toBeNull();
    expect(rig.outputNode(vec4(0.5)).isNode).toBe(true);
    expect(() => rig.render()).toThrow(/outputColorTransform = false/);
  });
  it('owns tone mapping with post: kit', () => {
    const { rig, renderer } = makeTestRig({ post: 'kit', rendererToneMapping: THREE.NoToneMapping });
    expect(renderer.toneMapping).not.toBe(THREE.NoToneMapping);
    expect(rig.ledger.original(renderer, 'toneMapping')).toBe(THREE.NoToneMapping);
  });
  it('writes tone mapping through the ledger with post: node', () => {
    const { rig, renderer } = makeTestRig({ post: 'node', rendererToneMapping: THREE.NoToneMapping, rendererExposure: 0.7 });
    expect(rig.postMode).toBe('node');
    expect(renderer.toneMapping).not.toBe(THREE.NoToneMapping);
    rig.ledger.revert();
    expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
    expect(renderer.toneMappingExposure).toBe(0.7);
  });
  it('scales sun and sky to the game exposure with post: none', () => {
    const one = makeTestRig({ post: 'none', rendererExposure: 1 }).rig;
    const half = makeTestRig({ post: 'none', rendererExposure: 0.5 }).rig;
    one.update(1 / 60); half.update(1 / 60);
    expect(half.sky.sun.intensity).toBeCloseTo(one.sky.sun.intensity * 2);
    expect(half.sky.uniforms.gain.value).toBeCloseTo(one.sky.uniforms.gain.value * 2);
  });
  it('survives a renderer exposure of 0 with post: none', () => {
    const { rig, renderer } = makeTestRig({ post: 'none', rendererExposure: 0 });
    rig.update(1 / 60);
    expect(Number.isFinite(rig.sky.sun.intensity)).toBe(true);
    expect(renderer.toneMappingExposure).toBe(0);
  });
  it('renders with renderer.render with post: none', () => {
    const { rig, renderer, scene, camera } = makeTestRig({ post: 'none' });
    renderer.render = vi.fn();
    rig.render();
    expect(renderer.render).toHaveBeenCalledWith(scene, camera);
  });
  it('builds outputNode graphs that share one grade, and builds no kit post stages', () => {
    const { rig } = makeTestRig({ post: 'node', preset: 'high' });
    const a = rig.outputNode(vec4(0.5)), b = rig.outputNode(vec4(0.2));
    expect(a).not.toBe(b);
    expect(rig.mirror).toBeNull();
    expect(() => rig.outputNode({})).toThrow(/TSL node/);
    rig.applyLook({ ...rig.exportLook(), gradeIntensity: 0.3 });
    expect(rig.exportLook().gradeIntensity).toBeCloseTo(0.3);
  });
  it('exports createPostNode from the public index', async () => {
    const { createPostNode } = await import('../src/index.js');
    const made = createPostNode(vec4(0.5), { bloom: true, grain: true });
    expect(made.node.isNode).toBe(true);
    expect(made.gradeAmount.isNode).toBe(true);
    expect(() => createPostNode(null)).toThrow(/getTextureNode/);
    made.dispose();
  });
  it('refuses outputNode outside post: node', () => {
    const { rig } = makeTestRig();
    expect(() => rig.outputNode(vec4(0.5))).toThrow(/post: 'node'/);
  });
  it('rejects an unknown post mode with the fix', () => {
    expect(() => makeTestRig({ post: 'custom' })).toThrow(/post: 'kit'/);
  });
  it('adds ray tracing to the kit\'s AO and contact shadows instead of replacing them', async () => {
    const { rig, scene } = makeTestRig();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    const before = { ao: rig.post.lightingTerms.ao.length, shadow: rig.post.lightingTerms.shadow.length };
    const tracer = await rig.enableRayTracing();
    expect(rig.post.raytracing).toBe(tracer);
    expect(rig.post.lightingTerms.ao).toHaveLength(before.ao + 1);
    expect(rig.post.lightingTerms.shadow).toHaveLength(before.shadow + 1);
    expect(rig.post.scenePass.contextNode.node).toBeNull();
  });
  it('carries ray tracing over a post rebuild after a late sun switch', async () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    const tracer = await rig.enableRayTracing();
    const before = rig.post;
    const terms = { ao: before.lightingTerms.ao.length, shadow: before.lightingTerms.shadow.length };
    const late = new THREE.DirectionalLight('#fff', 3); late.castShadow = true; scene.add(late);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    rig.update(1 / 60);
    warn.mockRestore();
    expect(rig.post).not.toBe(before);
    expect(rig.post.raytracing).toBe(tracer);
    expect(rig.post.lightingTerms.ao).toHaveLength(terms.ao);
    expect(rig.post.lightingTerms.shadow).toHaveLength(terms.shadow);
    expect(rig.post.scenePass.contextNode.node).toBeNull();
  });
  it('rebuilds post with the new sun after a late sun switch', () => {
    const { rig, scene } = makeTestRig({ sun: 'drive' });
    const before = rig.post;
    expect(before.sun).toBe(rig.sky.sun);
    before.gradeAmount.value = 0.4;
    const lut = new THREE.Data3DTexture(new Float32Array(16 * 16 * 16 * 4), 16, 16, 16);
    before.setCustomLUT(lut, 16);
    rig.daylight.setExposure(1.7);
    const exposure = rig.renderer.toneMappingExposure;
    const passGone = vi.spyOn(before.scenePass.renderTarget, 'dispose');
    const late = new THREE.DirectionalLight('#fff', 3); late.castShadow = true; scene.add(late);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    rig.update(1 / 60);
    warn.mockRestore();
    expect(rig.sky.sun).toBe(late);
    expect(rig.post).not.toBe(before);
    expect(rig.post.sun).toBe(late);
    expect(rig.post.gradeAmount.value).toBeCloseTo(0.4);
    expect(rig.post.customLut.activeTexture).toBe(lut);
    expect(rig.post.customLut.size.value).toBe(16);
    expect(rig.renderer.toneMappingExposure).toBeCloseTo(exposure);
    expect(passGone).toHaveBeenCalled();
  });
  it('frees every pass render target on createPost dispose', () => {
    const { rig } = makeTestRig({ preset: 'high' });
    const targets = [];
    const seen = new Set(), stack = [rig.post.pipeline.outputNode, rig.post.scenePass.contextNode];
    while (stack.length) {
      const n = stack.pop();
      if (!n || !n.isNode || seen.has(n)) continue;
      seen.add(n); stack.push(...n.getChildren());
      if (n.isPassNode || n.isRTTNode) targets.push(vi.spyOn(n.renderTarget, 'dispose'));
    }
    expect(targets.length).toBeGreaterThan(1);
    rig.post.dispose();
    for (const spy of targets) expect(spy).toHaveBeenCalled();
  });
});

describe('before/after toggle', () => {
  it('restores the game\'s look and returns to the kit look without drift', () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2), fill = new THREE.AmbientLight('#fff', 1);
    scene.add(gameSun, fill);
    const { rig, renderer } = makeTestRig({ scene, sun: 'drive', rendererExposure: 1 });
    rig.update(1 / 60);
    const kitState = [fill.intensity, gameSun.castShadow, renderer.toneMapping, scene.environment];
    for (let i = 0; i < 3; i++) {
      rig.setEnabled(false);
      expect(fill.intensity).toBe(1);
      expect(scene.environment).toBeNull();
      expect(rig.sky.dome.visible).toBe(false);
      rig.setEnabled(true); rig.update(1 / 60);
    }
    expect([fill.intensity, gameSun.castShadow, renderer.toneMapping, scene.environment]).toEqual(kitState);
  });
  it('runs no kit system while disabled, and re-enabling applies nothing twice', () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#ffffff', 2), fill = new THREE.AmbientLight('#fff', 1);
    scene.add(gameSun, fill);
    const { rig } = makeTestRig({ scene, sun: 'drive' });
    rig.update(1 / 60);
    rig.setEnabled(false);
    const lateFill = new THREE.HemisphereLight('#fff', '#000', 1);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(lateFill, mesh);
    const sunColour = gameSun.color.getHex(), sunPos = gameSun.position.clone();
    for (let i = 0; i < 130; i++) rig.update(1 / 60);
    expect(fill.intensity).toBe(1);
    expect(lateFill.intensity).toBe(1);
    expect(mesh.castShadow).toBe(false);
    expect(gameSun.color.getHex()).toBe(sunColour);
    expect(gameSun.position.equals(sunPos)).toBe(true);
    expect(scene.environment).toBeNull();
    expect(scene.fogNode).toBeFalsy();
    rig.setEnabled(true);
    for (let i = 0; i < 130; i++) rig.update(1 / 60);
    expect(fill.intensity).toBeCloseTo(0.35);
    expect(lateFill.intensity).toBeCloseTo(0.35);
    expect(mesh.castShadow).toBe(true);
  });
  it('puts daylight exposure back on re-enable with post: kit', () => {
    const { rig, renderer } = makeTestRig({ hour: 18.5, rendererExposure: 0.7 });
    rig.update(1 / 60);
    const kitExposure = renderer.toneMappingExposure;
    rig.setEnabled(false);
    expect(renderer.toneMappingExposure).toBe(0.7);
    rig.setEnabled(true);
    expect(renderer.toneMappingExposure).toBeCloseTo(kitExposure);
  });
  it('rematches the game exposure on re-enable with post: none', () => {
    const { rig, renderer } = makeTestRig({ post: 'none', rendererExposure: 1 });
    rig.update(1 / 60);
    const scale = rig.sky.exposureScale;
    rig.setEnabled(false);
    renderer.toneMappingExposure = 0.5;
    rig.update(1 / 60);
    rig.setEnabled(true);
    expect(rig.sky.exposureScale).toBeCloseTo(scale * 2);
    expect(renderer.toneMappingExposure).toBe(0.5);
  });
  it('is idempotent and keeps objects the game hid hidden', () => {
    const { rig } = makeTestRig({ sun: 'add' });
    rig.update(1 / 60);
    const sun = rig.sky.sun, intensity = sun.intensity;
    expect(rig.owned.has(sun)).toBe(true);
    rig.contact.mesh.visible = false;
    const reapply = vi.spyOn(rig.ledger, 'reapply'), revert = vi.spyOn(rig.ledger, 'revert');
    expect(rig.enabled).toBe(true);
    rig.setEnabled(false); rig.setEnabled(false);
    expect(rig.enabled).toBe(false);
    expect(revert).toHaveBeenCalledTimes(1);
    expect(sun.intensity).toBe(0);
    expect(sun.visible).toBe(false);
    rig.setEnabled(true); rig.setEnabled(true);
    expect(rig.enabled).toBe(true);
    expect(reapply).toHaveBeenCalledTimes(1);
    expect(sun.intensity).toBe(intensity);
    expect(sun.visible).toBe(true);
    expect(rig.sky.dome.visible).toBe(true);
    expect(rig.contact.mesh.visible).toBe(false);
  });
  it('renders the plain scene while disabled with post: kit', () => {
    const { rig, renderer, scene, camera } = makeTestRig();
    renderer.render = vi.fn();
    const kitRender = vi.spyOn(rig.post, 'render').mockImplementation(() => {});
    rig.setEnabled(false);
    rig.render();
    expect(renderer.render).toHaveBeenCalledWith(scene, camera);
    expect(kitRender).not.toHaveBeenCalled();
    rig.setEnabled(true);
    rig.render();
    expect(kitRender).toHaveBeenCalledTimes(1);
  });
  it('reverts the kit mip bias on renderer.contextNode while disabled', () => {
    const { rig, renderer } = makeTestRig({ preset: 'high' });
    expect(rig.upscale.scale).toBeLessThan(1);
    const kitNode = renderer.contextNode;
    expect(kitNode).not.toBeNull();
    expect(rig.ledger.original(renderer, 'contextNode')).toBeNull();
    rig.setEnabled(false);
    expect(renderer.contextNode).toBeNull();
    rig.setEnabled(true);
    expect(renderer.contextNode).toBe(kitNode);
  });
  it('reverts a mip bias the autoscaler applied while disabled', () => {
    const { rig, renderer } = makeTestRig({ preset: 'ultra' });
    expect(renderer.contextNode).toBeNull();
    rig.autoScaler.setScale(0.5);
    const kitNode = renderer.contextNode;
    expect(kitNode).not.toBeNull();
    rig.setEnabled(false);
    expect(renderer.contextNode).toBeNull();
    rig.setEnabled(true);
    expect(renderer.contextNode).toBe(kitNode);
  });
  it('leaves applyMipBias writing renderer.contextNode directly without a ledger', async () => {
    const { applyMipBias } = await import('../src/upscale.js');
    const renderer = { contextNode: null };
    applyMipBias(renderer, 0.5);
    expect(renderer.contextNode && renderer.contextNode.isNode).toBe(true);
  });
  it('forgets hidden objects that left rig.owned while disabled', () => {
    const { rig } = makeTestRig();
    const level = new THREE.Group();
    level.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    rig.scene.add(level);
    rig.addLevel(level);
    const proxies = [...rig.owned].filter((o) => o.isMesh && o.userData && o !== rig.sky.dome && o !== (rig.contact && rig.contact.mesh));
    rig.setEnabled(false);
    rig.removeLevel(level);
    const gone = proxies.filter((o) => !rig.owned.has(o));
    expect(gone.length).toBeGreaterThan(0);
    rig.setEnabled(true);
    for (const o of gone) expect(o.visible).toBe(false);
  });
  it('passes colour through outputNode graphs while disabled with post: node', () => {
    const { rig } = makeTestRig({ post: 'node' });
    const node = rig.outputNode(vec4(0.5));
    const uniforms = [], seen = new Set(), stack = [node];
    while (stack.length) {
      const n = stack.pop();
      if (!n || !n.isNode || seen.has(n)) continue;
      seen.add(n);
      if (n.isUniformNode) uniforms.push(n);
      stack.push(...n.getChildren());
    }
    const factor = uniforms.find((u) => u.name === 'directedLightingEnabled');
    expect(factor && factor.value).toBe(1);
    rig.setEnabled(false);
    expect(factor.value).toBe(0);
    expect(() => rig.render()).toThrow(/outputColorTransform = false/);
    rig.setEnabled(true);
    expect(factor.value).toBe(1);
  });
});

describe('adoptLights', () => {
  it('tracks a game light that the game animates after adoption', () => {
    const { rig, scene } = makeTestRig({ pools: { point: 2, spot: 0, spotShadows: 0 } });
    const torch = new THREE.PointLight('#f80', 5, 10); scene.add(torch);
    rig.adoptLights([torch]);
    torch.intensity = 7; torch.position.set(1, 2, 3);
    rig.update(1); rig.update(1);
    const slot = rig.pools.point.find((l) => l.intensity > 0);
    expect(slot.position.toArray()).toEqual([1, 2, 3]);
    expect(slot.intensity).toBeCloseTo(7);
    expect(torch.intensity).toBe(0);
  });
  it('keeps a value the game set only once, before adoption', () => {
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const lamp = new THREE.PointLight('#fff', 4, 10); scene.add(lamp);
    rig.adoptLights([lamp]); rig.update(1); rig.update(1);
    expect(rig.pools.point[0].intensity).toBeCloseTo(4);
    rig.releaseLights([lamp]);
    expect(lamp.intensity).toBe(4);
  });
  it('reports lights that do not fit the pools', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
    const res = rig.adoptLights([a, b]);
    expect(res.skipped).toEqual([{ light: b, reason: 'pool full' }]);
    expect(warn.mock.calls.some(([m]) => /pools: \{ point: 2/.test(m))).toBe(true);
    warn.mockRestore();
  });
  it('creates its pools at rig creation, owned, with the defaults', () => {
    const { rig } = makeTestRig({ preset: 'high' });
    expect(rig.pools.point.length).toBe(rig.quality.lampLights.dynamic);
    expect(rig.pools.spot.length).toBe(2);
    expect(rig.pools.spot.filter((s) => s.castShadow).length).toBe(1);
    for (const l of [...rig.pools.point, ...rig.pools.spot]) expect(rig.owned.has(l)).toBe(true);
  });
  it('drives a spot pool from an adopted spot light and its target', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 0, spot: 1, spotShadows: 1 } });
    const spot = new THREE.SpotLight('#fff', 3, 20, 0.5, 0.2); spot.castShadow = true;
    scene.add(spot, spot.target);
    spot.position.set(0, 5, 0); spot.target.position.set(2, 0, 0);
    rig.adoptLights([spot]);
    expect(spot.castShadow).toBe(false);
    expect(warn.mock.calls.filter(([m]) => /one-time shader recompile/.test(m)).length).toBe(1);
    rig.update(1); rig.update(1);
    const slot = rig.pools.spot[0];
    expect(slot.position.toArray()).toEqual([0, 5, 0]);
    expect(slot.target.position.toArray()).toEqual([2, 0, 0]);
    expect(slot.angle).toBeCloseTo(0.5);
    expect(slot.penumbra).toBeCloseTo(0.2);
    expect(slot.intensity).toBeCloseTo(3);
    spot.visible = false; rig.update(1);
    expect(slot.intensity).toBe(0);
    warn.mockRestore();
  });
  it('gives the game its lights back while disabled and re-adopts on enable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const lamp = new THREE.PointLight('#fff', 4, 10); lamp.castShadow = true; scene.add(lamp);
    rig.adoptLights([lamp]);
    lamp.intensity = 6;
    rig.update(1); rig.update(1);
    rig.setEnabled(false);
    expect(Object.getOwnPropertyDescriptor(lamp, 'intensity').get).toBeUndefined();
    expect(lamp.intensity).toBe(6);
    expect(lamp.castShadow).toBe(true);
    expect(rig.pools.point[0].intensity).toBe(0);
    lamp.intensity = 2;
    rig.setEnabled(true);
    expect(lamp.intensity).toBe(0);
    expect(lamp.castShadow).toBe(false);
    rig.update(1);
    expect(rig.pools.point[0].intensity).toBeCloseTo(2);
    rig.releaseLights();
    expect(lamp.intensity).toBe(2);
    expect(lamp.castShadow).toBe(true);
    rig.setEnabled(false); rig.setEnabled(true);
    expect(lamp.intensity).toBe(2);
    expect(Object.getOwnPropertyDescriptor(lamp, 'intensity').get).toBeUndefined();
    warn.mockRestore();
  });
  it('records skips cumulatively, ignores repeats and skips unsupported types with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const a = new THREE.PointLight(), b = new THREE.PointLight(), rect = new THREE.RectAreaLight();
    scene.add(a, b, rect);
    expect(rig.adoptLights([a])).toEqual({ adopted: [a], skipped: [] });
    expect(rig.adoptLights([a])).toEqual({ adopted: [], skipped: [] });
    const res = rig.adoptLights([rect, b]);
    expect(res.skipped).toEqual([{ light: rect, reason: 'unsupported type' }, { light: b, reason: 'pool full' }]);
    rig.adoptLights([b]);
    expect(rig.adoptionSkips).toEqual([
      { light: rect, reason: 'unsupported type' },
      { light: b, reason: 'pool full' },
      { light: b, reason: 'pool full' },
    ]);
    expect(warn.mock.calls.some(([m]) => /PointLight or SpotLight/.test(m) && /Fix:/.test(m))).toBe(true);
    warn.mockRestore();
  });
  it('gives a shadowed game spot the shadow slot even when an unshadowed spot is nearer', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 0, spot: 2, spotShadows: 1 } });
    const near = new THREE.SpotLight('#fff', 3, 20); near.position.set(0, 1, -2);
    const far = new THREE.SpotLight('#fff', 3, 20); far.position.set(0, 1, -15); far.castShadow = true;
    scene.add(near, near.target, far, far.target);
    rig.adoptLights([near, far]);
    rig.update(1); rig.update(1);
    const shadowSlot = rig.pools.spot.find((s) => s.castShadow);
    const plainSlot = rig.pools.spot.find((s) => !s.castShadow);
    expect(shadowSlot.position.toArray()).toEqual([0, 1, -15]);
    expect(shadowSlot.intensity).toBeCloseTo(3);
    expect(plainSlot.position.toArray()).toEqual([0, 1, -2]);
    expect(plainSlot.intensity).toBeCloseTo(3);
    warn.mockRestore();
  });
  it('darkens the slot of a light the game removes from the scene', () => {
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const torch = new THREE.PointLight('#f80', 5, 10); scene.add(torch);
    rig.adoptLights([torch]);
    rig.update(1); rig.update(1);
    expect(rig.pools.point[0].intensity).toBeCloseTo(5);
    scene.remove(torch);
    rig.update(1); rig.update(1);
    expect(rig.pools.point[0].intensity).toBe(0);
  });
  it('warns that adopting a spot with a map recompiles shaders', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 0, spot: 1, spotShadows: 0 } });
    const gobo = new THREE.SpotLight('#fff', 3, 20); gobo.map = new THREE.Texture();
    scene.add(gobo, gobo.target);
    rig.adoptLights([gobo]);
    const hits = warn.mock.calls.filter(([m]) => /map/.test(m) && /recompile/.test(m) && /Cause:/.test(m) && /Fix:/.test(m));
    expect(hits.length).toBe(1);
    warn.mockRestore();
  });
  it('names point lights in the shadow warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const lamp = new THREE.PointLight(); lamp.castShadow = true; scene.add(lamp);
    rig.adoptLights([lamp]);
    expect(warn.mock.calls.some(([m]) => /adopted point lights lose their shadows/.test(m))).toBe(true);
    warn.mockRestore();
  });
});

describe('ledger entries with a target', () => {
  it('forget drops the entries registered for that target', () => {
    const l = createLedger(), t = {}, calls = [];
    l.add({ target: t, apply: () => calls.push('apply'), revert: () => calls.push('revert') });
    l.forget(t);
    l.revert(); l.reapply();
    expect(calls).toEqual(['apply']);
  });
});

describe('adoptMaterials', () => {
  it('upgrades each slot of a multi-material mesh separately and keeps authored maps', () => {
    const { rig, scene } = makeTestRig();
    const map = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const glass = new THREE.MeshStandardMaterial({ name: 'window_glass', normalMap: map });
    const frame = new THREE.MeshStandardMaterial({ name: 'frame' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), [frame, glass]); scene.add(mesh);
    const res = rig.adoptMaterials(mesh);
    expect(mesh.material[0]).toBe(frame);
    expect(mesh.material[1].isMeshPhysicalNodeMaterial).toBe(true);
    expect(mesh.material[1].normalMap).toBe(map);
    expect(res.upgraded.map((u) => [u.slot, u.kind])).toEqual([[1, 'glass']]);
  });
  it('passes the authored map to foliage as albedo', () => {
    const { rig, scene } = makeTestRig();
    const map = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const leaf = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ name: 'leaves', map }));
    scene.add(leaf); rig.adoptMaterials(leaf);
    expect(leaf.material.userData.trace.map).toBe(map);
  });
  it('gives both slots back while disabled and upgrades them again on enable', () => {
    const { rig, scene } = makeTestRig();
    const glass = new THREE.MeshStandardMaterial({ name: 'glass' });
    const pond = new THREE.MeshStandardMaterial({ name: 'pond' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), [glass, pond]); scene.add(mesh);
    rig.update(1 / 60);
    const res = rig.adoptMaterials(mesh);
    const [toGlass, toWater] = res.upgraded.map((u) => u.to);
    expect(res.upgraded.map((u) => u.kind)).toEqual(['glass', 'water']);
    expect(mesh.castShadow).toBe(false);
    rig.setEnabled(false);
    expect(mesh.material[0]).toBe(glass);
    expect(mesh.material[1]).toBe(pond);
    expect(mesh.castShadow).toBe(false);
    rig.setEnabled(true);
    expect(mesh.material[0]).toBe(toGlass);
    expect(mesh.material[1]).toBe(toWater);
    expect(mesh.castShadow).toBe(false);
    for (let i = 0; i < 61; i++) rig.update(1 / 60);
    expect(mesh.castShadow).toBe(false);
  });
  it('waits for enable when adopted while disabled', () => {
    const { rig, scene } = makeTestRig();
    const glass = new THREE.MeshStandardMaterial({ name: 'glass' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), glass); scene.add(mesh);
    rig.setEnabled(false);
    const res = rig.adoptMaterials(mesh);
    expect(mesh.material).toBe(glass);
    // Calling adoptMaterials a second time while still disabled must not build or leak a duplicate material.
    expect(rig.adoptMaterials(mesh).upgraded).toEqual([]);
    rig.setEnabled(true);
    expect(mesh.material).toBe(res.upgraded[0].to);
    expect(rig.adoptMaterials(mesh).upgraded).toEqual([]);
  });
  it('leaves a slot whose upgrade would pass 16 samplers as authored, with a warning naming it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig();
    const tex = () => new THREE.DataTexture(new Uint8Array(4), 1, 1);
    for (let i = 0; i < 10; i++) {
      const s = new THREE.SpotLight('#fff', 0); s.map = tex(); scene.add(s);
    }
    const heavy = new THREE.MeshStandardMaterial({
      name: 'heavy_glass', map: tex(), normalMap: tex(), roughnessMap: tex(), metalnessMap: tex(), aoMap: tex(), emissiveMap: tex(),
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), heavy); scene.add(mesh);
    const res = rig.adoptMaterials(mesh);
    expect(mesh.material).toBe(heavy);
    expect(res.upgraded).toEqual([]);
    expect(res.skipped).toEqual([{ mesh, slot: 0, reason: 'sampler budget' }]);
    expect(warn.mock.calls.some(([m]) => m.includes('"heavy_glass"') && m.includes('sampler budget'))).toBe(true);
    warn.mockRestore();
  });
  it('counts the scene environment and the transmission copy against 16 samplers', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tex = () => new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const run = (spots) => {
      const { rig, scene } = makeTestRig({ pools: { point: 0, spot: 0, spotShadows: 0 } });
      for (let i = 0; i < spots; i++) {
        const s = new THREE.SpotLight('#fff', 0); s.map = tex(); scene.add(s);
      }
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({
        name: 'glass', map: tex(), normalMap: tex(), roughnessMap: tex(), metalnessMap: tex(), aoMap: tex(), emissiveMap: tex(),
      }));
      // Added after adoption: the rig still counts its own scene's lights and environment.
      const res = rig.adoptMaterials(mesh); scene.add(mesh);
      return res;
    };
    // 6 maps + environment + transmission + shadow + spots: 16 fits, 17 does not.
    expect(run(7).upgraded.map((u) => u.kind)).toEqual(['glass']);
    expect(run(8).skipped.map((s) => s.reason)).toEqual(['sampler budget']);
    warn.mockRestore();
  });
  it('leaves kit-owned meshes and kit-made materials alone', () => {
    const { rig, scene } = makeTestRig();
    const kitGlass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ name: 'glass' }));
    scene.add(kitGlass); rig.own(kitGlass);
    const made = rig.adoptMaterials(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ name: 'glass' }))).upgraded[0].to;
    const reused = new THREE.Mesh(new THREE.BoxGeometry(), made.clone()); scene.add(reused);
    const res = rig.adoptMaterials(scene);
    expect(res.upgraded).toEqual([]);
    expect(kitGlass.material.isMeshStandardMaterial).toBe(true);
  });
  it('leaves materials alone in rig.prepareGLTF and reports what it detected', () => {
    const { rig, scene } = makeTestRig();
    const glass = new THREE.MeshStandardMaterial({ name: 'glass' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), glass); scene.add(mesh);
    const res = rig.prepareGLTF(mesh);
    expect(mesh.material).toBe(glass);
    expect(res.upgradedMaterials).toEqual([]);
    expect(res.detected).toEqual([{ mesh, slot: 0, material: glass, kind: 'glass' }]);
  });
});

describe('overhaul', () => {
  const box = (name, opts = {}) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(opts));
    m.name = name;
    return m;
  };
  const skinned = (name) => {
    const bone = new THREE.Bone(); bone.name = `${name}-hips`;
    const geo = new THREE.BoxGeometry();
    const n = geo.attributes.position.count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).fill(0.25), 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial()); mesh.name = `${name}-body`;
    const armature = new THREE.Group(); armature.name = name;
    armature.add(bone, mesh);
    mesh.bind(new THREE.Skeleton([bone]));
    return { armature, mesh, bone };
  };

  it('classifies animated objects and listed actors as actors, the rest as level', () => {
    const root = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); wall.name = 'wall';
    const door = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); door.name = 'door';
    const crate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); crate.name = 'crate';
    root.add(wall, door, crate);
    const clip = new THREE.AnimationClip('open', 1, [new THREE.NumberKeyframeTrack('door.rotation[y]', [0, 1], [0, 1])]);
    const { rig, scene } = makeTestRig({ overhaul: { actors: [crate] } });
    scene.add(root); rig.prepareGLTF({ scene: root, animations: [clip] });
    expect(rig.actors).toEqual(expect.arrayContaining([door, crate]));
    expect(rig.overhaul.levels).toContain(wall);
    expect(door.userData.mergedShadow).toBeFalsy();
  });
  it('lets explicit options override the overhaul defaults', () => {
    const { rig } = makeTestRig({ overhaul: true, post: 'none' });
    expect(rig.postMode).toBe('none');
  });
  it('fills in sun and post defaults only when they are not passed', () => {
    expect(makeTestRig({ overhaul: true }).rig.postMode).toBe('kit');
    expect(makeTestRig({ overhaul: true, sun: 'none' }).rig.sunSource).toBe('none');
  });
  it('is off by default: rig.overhaul is null and prepareGLTF takes nothing over', () => {
    const { rig, scene } = makeTestRig();
    const wall = box('wall'); scene.add(wall);
    rig.prepareGLTF(wall);
    expect(rig.overhaul).toBeNull();
    expect(rig.levels).toEqual([]);
  });
  it('takes over a pre-populated scene at creation, leaving kit-owned objects alone', () => {
    const scene = new THREE.Scene();
    const level = new THREE.Group(); level.name = 'level';
    const pane = box('window', { name: 'glass' });
    level.add(box('floor'), box('pillar'), pane);
    const lamp = new THREE.PointLight(0xffaa66, 5); lamp.name = 'lamp';
    const spot = new THREE.SpotLight(0xffffff, 3); spot.name = 'spot';
    level.add(lamp, spot);
    const prop = box('statue');
    scene.add(level, prop, new THREE.PerspectiveCamera());
    const { rig } = makeTestRig({ scene, overhaul: true });
    expect(rig.overhaul.levels).toEqual([level, prop]);
    expect(rig.levels).toEqual([level, prop]);
    expect(rig.overhaul.actors).toEqual([]);
    expect(lamp.intensity).toBe(0);
    expect(spot.intensity).toBe(0);
    expect(pane.material.isMeshPhysicalNodeMaterial).toBe(true);
    expect([...rig.owned].some((o) => rig.levels.includes(o))).toBe(false);
  });
  it('treats a skinned mesh as an actor: its armature, never merged', () => {
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group();
    const hero = skinned('hero');
    const ground = box('ground');
    root.add(hero.armature, ground);
    scene.add(root);
    rig.prepareGLTF(root);
    expect(rig.actors).toContain(hero.armature);
    expect(rig.overhaul.actors).toEqual([hero.armature]);
    expect(rig.overhaul.levels).toEqual([ground]);
    expect(hero.mesh.userData.mergedShadow).toBeFalsy();
    expect(ground.userData.mergedShadow).toBe(true);
  });
  it('maps an animated bone to its armature and resolves uuid track names', () => {
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group();
    const hero = skinned('hero');
    const lift = box('lift');
    const wall = box('wall');
    root.add(hero.armature, lift, wall); scene.add(root);
    const clip = new THREE.AnimationClip('walk', 1, [
      new THREE.QuaternionKeyframeTrack(`${hero.bone.name}.quaternion`, [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.VectorKeyframeTrack(`${lift.uuid}.position`, [0, 1], [0, 0, 0, 0, 1, 0]),
    ]);
    rig.prepareGLTF({ scene: root, animations: [clip] });
    expect(rig.overhaul.actors).toEqual(expect.arrayContaining([hero.armature, lift]));
    expect(rig.overhaul.actors).not.toContain(hero.bone);
    expect(rig.overhaul.levels).toEqual([wall]);
  });
  it('is idempotent: prepareGLTF twice on the same root adopts and merges once', () => {
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group();
    const wall = box('wall'), door = box('door');
    const lamp = new THREE.PointLight(0xffffff, 4);
    wall.add(lamp);
    root.add(wall, door); scene.add(root);
    const gltf = { scene: root, animations: [new THREE.AnimationClip('open', 1, [new THREE.NumberKeyframeTrack('door.rotation[y]', [0, 1], [0, 1])])] };
    rig.prepareGLTF(gltf);
    const owned = rig.owned.size, levels = rig.levels.length, skips = rig.adoptionSkips.length;
    rig.prepareGLTF(gltf);
    expect(rig.levels.length).toBe(levels);
    expect(rig.owned.size).toBe(owned);
    expect(rig.actors.filter((a) => a === door)).toHaveLength(1);
    expect(rig.overhaul.levels).toEqual([wall]);
    expect(rig.overhaul.actors).toEqual([door]);
    expect(rig.adoptionSkips.length).toBe(skips);
    expect(lamp.intensity).toBe(0);
    rig.setEnabled(false);
    expect(lamp.intensity).toBe(4);
  });
  it('keeps a level child that holds an actor a level, merging only its static meshes', () => {
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group();
    const house = new THREE.Group(); house.name = 'house';
    const walls = box('walls'), shutter = box('shutter');
    house.add(walls, shutter); root.add(house); scene.add(root);
    rig.prepareGLTF({ scene: root, animations: [new THREE.AnimationClip('flap', 1, [new THREE.NumberKeyframeTrack('shutter.rotation[x]', [0, 1], [0, 1])])] });
    expect(rig.overhaul.levels).toEqual([house]);
    expect(rig.overhaul.actors).toEqual([shutter]);
    expect(walls.userData.mergedShadow).toBe(true);
    expect(shutter.userData.mergedShadow).toBeFalsy();
  });
  it('warns with a fix when a listed actor is not under the root', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group(); root.add(box('wall')); scene.add(root);
    const stray = box('stray');
    rig.prepareGLTF(root, { actors: [stray] });
    const msg = warn.mock.calls.map((c) => c[0]).find((m) => /stray/.test(m));
    expect(msg).toMatch(/Cause:.*Fix:/s);
    expect(rig.actors).not.toContain(stray);
    warn.mockRestore();
  });
  it('rejects a malformed overhaul option with a fix', () => {
    expect(() => makeTestRig({ overhaul: 'yes' })).toThrow(/overhaul.*Fix:/s);
    expect(() => makeTestRig({ overhaul: { actors: [box('ok'), {}] } })).toThrow(/actors\[1\] must be an Object3D, got object.*Fix:/s);
    expect(() => makeTestRig({ overhaul: { actors: [null] } })).toThrow(/actors\[0\].*got null/);
  });
  it('classifies a model the same at creation as through prepareGLTF: loose bones never make the level an actor', () => {
    const model = () => {
      const R = new THREE.Group(); R.name = 'model';
      const { mesh, bone } = skinned('hero');
      R.add(bone, mesh, box('ground')); // bones and skinned mesh straight under the model root, beside static ground
      return { R, mesh, ground: R.children[2] };
    };
    const a = model();
    const scene = new THREE.Scene(); scene.add(a.R);
    const created = makeTestRig({ scene, overhaul: true }).rig;
    expect(created.overhaul.actors).toEqual([a.mesh]);
    expect(created.actors).not.toContain(a.R);
    expect(created.overhaul.levels).toEqual([a.R]);
    expect(a.ground.userData.mergedShadow).toBe(true);
    expect(a.mesh.userData.mergedShadow).toBeFalsy();

    const b = model();
    const { rig, scene: s2 } = makeTestRig({ overhaul: true });
    s2.add(b.R); rig.prepareGLTF(b.R);
    expect(rig.overhaul.actors).toEqual([b.mesh]);
    expect(b.ground.userData.mergedShadow).toBe(true);
  });
  it('never climbs the armature to a node that holds static meshes', () => {
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group();
    const hero = skinned('hero');
    const plinth = box('plinth');
    hero.armature.add(plinth); // static mesh inside the armature node
    root.add(hero.armature); scene.add(root);
    rig.prepareGLTF(root);
    expect(rig.overhaul.actors).toEqual([hero.mesh]);
    expect(rig.overhaul.levels).toEqual([hero.armature]);
    expect(plinth.userData.mergedShadow).toBe(true);
  });
  it('warns only when the prepared root sits under a graph outside the scene', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ overhaul: true });
    const loose = new THREE.Group(); loose.add(box('wall'));
    rig.prepareGLTF(loose); scene.add(loose);
    expect(warn.mock.calls.some((c) => /outside the rig's scene/.test(c[0]))).toBe(false);
    const holder = new THREE.Group(); const attached = new THREE.Group(); attached.add(box('wall2')); holder.add(attached);
    rig.prepareGLTF(attached);
    const msg = warn.mock.calls.map((c) => c[0]).find((m) => /outside the rig's scene/.test(m));
    expect(msg).toMatch(/Cause:.*Fix:/s);
    warn.mockRestore();
  });
  it('ignores a track that animates the root or scene itself, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scene = new THREE.Scene(); scene.name = 'world';
    const wall = box('wall'); scene.add(wall);
    const clip = new THREE.AnimationClip('bob', 1, [new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 0, 1, 0])]);
    const { rig } = makeTestRig({ scene, overhaul: { animations: [clip] } });
    expect(rig.actors).not.toContain(scene);
    expect(rig.overhaul.levels).toEqual([wall]);
    const root = new THREE.Group(); root.name = 'ship'; const deck = box('deck'); root.add(deck); scene.add(root);
    rig.prepareGLTF({ scene: root, animations: [new THREE.AnimationClip('sail', 1, [new THREE.VectorKeyframeTrack('ship.position', [0, 1], [0, 0, 0, 1, 0, 0])])] });
    expect(rig.actors).not.toContain(root);
    expect(rig.overhaul.levels).toContain(deck);
    const msgs = warn.mock.calls.map((c) => c[0]).filter((m) => /ignored track/.test(m));
    expect(msgs).toHaveLength(2);
    for (const m of msgs) expect(m).toMatch(/Cause:.*Fix:/s);
    warn.mockRestore();
  });
  it('adds actors before levels, so a level holding an actor is merged once', () => {
    const { rig, scene } = makeTestRig({ overhaul: true });
    const root = new THREE.Group();
    const house = new THREE.Group();
    const walls = box('walls'), shutter = box('shutter');
    house.add(walls, shutter); root.add(house); scene.add(root);
    const add = vi.spyOn(scene, 'add');
    rig.prepareGLTF({ scene: root, animations: [new THREE.AnimationClip('flap', 1, [new THREE.NumberKeyframeTrack('shutter.rotation[x]', [0, 1], [0, 1])])] });
    const proxies = add.mock.calls.flat().filter((o) => o && o.userData && o.userData.shadowProxy);
    expect(proxies.length).toBeLessThanOrEqual(1);
    expect(rig.overhaul.levels).toEqual([house]);
    expect(shutter.userData.mergedShadow).toBeFalsy();
    add.mockRestore();
  });
});

describe('rig.check', () => {
  const item = (rig, id) => rig.check().items.find((i) => i.id === id);
  const mesh = (name, material = new THREE.MeshStandardMaterial(), geometry = new THREE.BoxGeometry()) => {
    const m = new THREE.Mesh(geometry, material); m.name = name; return m;
  };
  const texturedMaterial = (name, count) => {
    const m = new THREE.MeshPhysicalMaterial({ name }), t = new THREE.Texture();
    const keys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'clearcoatMap', 'clearcoatNormalMap',
      'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap',
      'iridescenceThicknessMap', 'specularColorMap', 'specularIntensityMap', 'anisotropyMap', 'alphaMap', 'bumpMap'];
    for (const k of keys.slice(0, count)) m[k] = t;
    return m;
  };

  it('lists every item in table order, ok while nothing fails', () => {
    const { rig } = makeTestRig();
    const report = rig.check();
    expect(report.items.map((i) => i.id)).toEqual(['renderer', 'sky-radius', 'environment', 'foreign-lights-node', 'actor-merged', 'sampler-budget',
      'duplicate-sun', 'fill-doubled', 'render-loop', 'world-scale', 'pools', 'takeover', 'levels']);
    expect(report.ok).toBe(true);
    for (const i of report.items) {
      expect(['pass', 'warn', 'fail']).toContain(i.status);
      expect(typeof i.message).toBe('string');
    }
  });
  it('is read-only: it writes nothing to the scene or the ledger', () => {
    const { rig, scene } = makeTestRig();
    const wall = mesh('wall'); wall.geometry.boundingBox = null; scene.add(wall);
    const set = vi.spyOn(rig.ledger, 'set'), add = vi.spyOn(scene, 'add');
    const children = scene.children.length, env = scene.environment;
    rig.check();
    expect(set).not.toHaveBeenCalled(); expect(add).not.toHaveBeenCalled();
    expect(scene.children.length).toBe(children); expect(scene.environment).toBe(env);
    expect(wall.geometry.boundingBox).toBeNull();
  });

  const gbuffer = () => new URLSearchParams('g.ssgi=half-resolution&g.ssr=half-resolution');
  it('passes renderer with shadow maps on and no readable device', () => {
    const i = item(makeTestRig().rig, 'renderer');
    expect(i.status).toBe('pass');
  });
  it('fails renderer when the kit sun casts shadows but renderer.shadowMap.enabled is false, and the fix clears it', () => {
    const { rig, renderer } = makeTestRig({ shadowMapEnabled: false });
    const i = item(rig, 'renderer');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/renderer\.shadowMap\.enabled = true/);
    expect(i.fix).toMatch(/createRenderer\(\)/);
    expect(rig.check().ok).toBe(false);
    renderer.shadowMap.enabled = true;
    expect(item(rig, 'renderer').status).toBe('pass');
  });
  it("passes renderer without shadow maps when sun: 'none' (no kit shadows to draw)", () => {
    expect(item(makeTestRig({ shadowMapEnabled: false, sun: 'none' }).rig, 'renderer').status).toBe('pass');
  });
  it("fails renderer when post: 'kit' needs more colour attachment bytes than the device allows", () => {
    // TRAA, SSGI and SSR: the scene pass writes output, velocity, normal, diffuseColor and metalrough, 5 x 8 bytes.
    const { rig, renderer } = makeTestRig({ query: gbuffer(), deviceLimits: { maxColorAttachmentBytesPerSample: 32 } });
    const i = item(rig, 'renderer');
    expect(i.status).toBe('fail');
    expect(i.message).toMatch(/maxColorAttachmentBytesPerSample/);
    expect(i.fix).toMatch(/createRenderer\(\)/);
    expect(i.fix).toMatch(/queryAdapterLimits\(undefined, 'high-performance'\)/);
    renderer.backend.device.limits.maxColorAttachmentBytesPerSample = 64;
    expect(item(rig, 'renderer').status).toBe('pass');
  });
  it("passes renderer limits that fit post: 'kit', and ignores them with post: 'node'", () => {
    expect(item(makeTestRig({ deviceLimits: { maxColorAttachmentBytesPerSample: 64 } }).rig, 'renderer').status).toBe('pass');
    expect(item(makeTestRig({ query: gbuffer(), post: 'node', deviceLimits: { maxColorAttachmentBytesPerSample: 32 } }).rig, 'renderer').status).toBe('pass');
  });

  it('passes sky-radius when the dome fits the far plane', () => {
    const { rig } = makeTestRig({ far: 1000 });
    expect(item(rig, 'sky-radius').status).toBe('pass');
  });
  it('fails sky-radius when the camera far plane is too short', () => {
    const { rig } = makeTestRig({ far: 1000 });
    rig.sky.setRadius(5000);
    const i = item(rig, 'sky-radius');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/camera\.far/);
    expect(rig.check().ok).toBe(false);
  });
  it('passes sky-radius while the rig is disabled even if the camera moved or far shrank', () => {
    const { rig, camera } = makeTestRig({ far: 1000 });
    rig.update(1 / 60);
    rig.setEnabled(false);
    camera.position.set(5000, 0, 5000);
    camera.far = 200;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const i = item(rig, 'sky-radius');
    expect(i.status).toBe('pass');
    expect(rig.check().ok).toBe(true);
  });

  it('passes environment when scene.environment is set, noting a respected one', () => {
    expect(item(makeTestRig().rig, 'environment').status).toBe('pass');
    const scene = new THREE.Scene(); scene.environment = new THREE.Texture();
    const i = item(makeTestRig({ scene }).rig, 'environment');
    expect(i.status).toBe('pass');
    expect(i.message).toMatch(/game's own/);
  });
  it('fails environment when scene.environment is null while enabled', () => {
    const { rig, scene } = makeTestRig();
    scene.environment = null;
    const i = item(rig, 'environment');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/scene\.environment/);
  });

  it('passes foreign-lights-node when game materials have no lightsNode', () => {
    const { rig, scene } = makeTestRig();
    scene.add(new THREE.PointLight(), mesh('crate'));
    expect(item(rig, 'foreign-lights-node').status).toBe('pass');
  });
  it('fails foreign-lights-node when a game lightsNode leaves out a visible game light', () => {
    const { rig, scene } = makeTestRig();
    const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
    const material = new THREE.MeshStandardNodeMaterial({ name: 'crateMat' });
    material.lightsNode = lights([a]);
    scene.add(mesh('crate', material));
    const i = item(rig, 'foreign-lights-node');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/crateMat/); expect(i.fix).toMatch(/lightsNode/);
  });
  it('names a shared failing material once and skips a lightsNode without getLights', () => {
    const { rig, scene } = makeTestRig();
    const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
    const shared = new THREE.MeshStandardNodeMaterial({ name: 'sharedMat' });
    shared.lightsNode = lights([a]);
    const odd = new THREE.MeshStandardNodeMaterial({ name: 'oddMat' });
    odd.lightsNode = { isNode: true };
    scene.add(mesh('one', shared), mesh('two', shared), mesh('three', odd));
    const i = item(rig, 'foreign-lights-node');
    expect(i.status).toBe('fail');
    expect(i.message.match(/sharedMat/g)).toHaveLength(1);
    expect(i.message).not.toMatch(/oddMat/);
  });

  it('passes actor-merged when no actor is merged', () => {
    const { rig, scene } = makeTestRig();
    const door = mesh('door'); scene.add(door); rig.addActor(door);
    expect(item(rig, 'actor-merged').status).toBe('pass');
  });
  it('fails actor-merged when an actor mesh is in a shadow merge', () => {
    const { rig, scene } = makeTestRig();
    const group = new THREE.Group(), door = mesh('door'); group.add(door); scene.add(group);
    rig.addActor(group);
    door.userData.mergedShadow = true;
    const i = item(rig, 'actor-merged');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/removeLevel/); expect(i.fix).toMatch(/addActor/);
  });

  it('passes sampler-budget with light materials', () => {
    const { rig, scene } = makeTestRig();
    scene.add(mesh('crate'));
    expect(item(rig, 'sampler-budget').status).toBe('pass');
  });
  it('fails sampler-budget over 16 samplers, naming the material', () => {
    const { rig, scene } = makeTestRig();
    scene.add(mesh('crate', texturedMaterial('heavyMat', 20)));
    const i = item(rig, 'sampler-budget');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/heavyMat/);
  });
  it('warns sampler-budget near 16 samplers, naming the material', () => {
    const { rig, scene } = makeTestRig();
    scene.add(mesh('crate', texturedMaterial('nearMat', 10)));
    expect(rig.inspectMaterials().materials.find((m) => m.name === 'nearMat').status).toBe('warn');
    const i = item(rig, 'sampler-budget');
    expect(i.status).toBe('warn');
    expect(i.fix).toMatch(/nearMat/);
  });

  it('passes duplicate-sun when the kit drives the game sun', () => {
    const scene = new THREE.Scene(); scene.add(new THREE.DirectionalLight());
    expect(item(makeTestRig({ scene }).rig, 'duplicate-sun').status).toBe('pass');
  });
  it("warns duplicate-sun in sun: 'drive' listing the game's other directional lights, cleared by removing or zeroing them", () => {
    const scene = new THREE.Scene();
    const main = new THREE.DirectionalLight('#fff', 3); main.castShadow = true; main.name = 'main';
    const rim = new THREE.DirectionalLight('#fff', 1); rim.name = 'rim';
    scene.add(main, rim);
    const { rig } = makeTestRig({ scene });
    const i = item(rig, 'duplicate-sun');
    expect(i.status).toBe('warn');
    expect(i.message).toMatch(/"rim"/);
    expect(i.message).toMatch(/"main"/);
    expect(i.fix).toMatch(/leave this warning/);
    rim.intensity = 0;
    expect(item(rig, 'duplicate-sun').status).toBe('pass');
    rim.intensity = 1; scene.remove(rim);
    expect(item(rig, 'duplicate-sun').status).toBe('pass');
  });
  it("clears duplicate-sun with sun: 'add' once the game sun leaves the scene", () => {
    const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight(); scene.add(gameSun);
    const { rig } = makeTestRig({ scene, sun: 'add' });
    expect(item(rig, 'duplicate-sun').status).toBe('warn');
    scene.remove(gameSun);
    expect(item(rig, 'duplicate-sun').status).toBe('pass');
  });
  it("warns duplicate-sun with sun: 'add' beside a game sun", () => {
    const scene = new THREE.Scene(); scene.add(new THREE.DirectionalLight());
    const i = item(makeTestRig({ scene, sun: 'add' }).rig, 'duplicate-sun');
    expect(i.status).toBe('warn');
    expect(i.fix).toMatch(/sun: 'drive'/);
  });

  it('passes fill-doubled when the kit dims the fills', () => {
    const scene = new THREE.Scene(); scene.add(new THREE.AmbientLight('#fff', 1));
    expect(item(makeTestRig({ scene }).rig, 'fill-doubled').status).toBe('pass');
  });
  it("warns fill-doubled with sun: 'add' and a fill at full intensity", () => {
    const scene = new THREE.Scene(); scene.add(new THREE.HemisphereLight('#fff', '#000', 1));
    const i = item(makeTestRig({ scene, sun: 'add' }).rig, 'fill-doubled');
    expect(i.status).toBe('warn');
    expect(i.fix).toMatch(/fillScale/);
    expect(i.fix).toMatch(/sun: 'drive'/);
    expect(i.fix).not.toMatch(/\*=/);
  });

  it('passes render-loop when rig.render() is called', () => {
    const { rig } = makeTestRig({ post: 'kit' });
    rig.post.render = () => {};
    for (let i = 0; i < 60; i++) { rig.update(1 / 60); rig.render(); }
    expect(item(rig, 'render-loop').status).toBe('pass');
  });
  it('fails render-loop when rig.render() is never called', () => {
    const { rig } = makeTestRig({ post: 'kit' });
    for (let i = 0; i < 60; i++) rig.update(1 / 60);
    const i = item(rig, 'render-loop');
    expect(i.status).toBe('fail');
    expect(i.fix).toMatch(/rig\.render\(\)/);
  });
  it('passes render-loop while disabled', () => {
    const { rig } = makeTestRig({ post: 'kit' });
    for (let i = 0; i < 60; i++) rig.update(1 / 60);
    rig.setEnabled(false);
    expect(item(rig, 'render-loop').status).toBe('pass');
  });

  it('passes world-scale for a metre-sized scene', () => {
    const { rig, scene } = makeTestRig();
    scene.add(mesh('house', undefined, new THREE.BoxGeometry(100, 10, 100)));
    expect(item(rig, 'world-scale').status).toBe('pass');
  });
  it('warns world-scale when the game scene is far larger than worldScale suggests', () => {
    const { rig, scene } = makeTestRig();
    scene.add(mesh('city', undefined, new THREE.BoxGeometry(5000, 10, 5000)));
    const i = item(rig, 'world-scale');
    expect(i.status).toBe('warn');
    expect(i.fix).toMatch(/worldScale: 100/);
    expect(i.fix).toMatch(/2 units tall/);
  });
  it('does not repeat worldScale: 100 when worldScale is already 100', () => {
    const { rig, scene } = makeTestRig({ worldScale: 100 });
    scene.add(mesh('planet', undefined, new THREE.BoxGeometry(500000, 10, 10)));
    const i = item(rig, 'world-scale');
    expect(i.status).toBe('warn');
    expect(i.fix).not.toMatch(/worldScale: 100/);
    expect(i.fix).toMatch(/already 100/);
  });

  it('passes pools when every adopted light fits', () => {
    const { rig, scene } = makeTestRig({ pools: { point: 2, spot: 0, spotShadows: 0 } });
    const a = new THREE.PointLight(); scene.add(a); rig.adoptLights([a]);
    expect(item(rig, 'pools').status).toBe('pass');
  });
  it('warns pools when adoptLights skipped a light for a full pool, naming the pools value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
    rig.adoptLights([a, b]);
    const i = item(rig, 'pools');
    expect(i.status).toBe('warn');
    expect(i.fix).toMatch(/pools: \{ point: 2 \}/);
    // A skipped light is not adopted; it keeps lighting the scene as an ordinary light.
    expect(i.message).not.toMatch(/dark/);
    expect(i.message).toMatch(/ordinary scene light/);
    expect(i.fix).toMatch(/rig\.adoptLights\(\[/);
    warn.mockRestore();
  });
  it('clears pools once the skipped light is adopted after a release', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
    rig.adoptLights([a, b]);
    expect(item(rig, 'pools').status).toBe('warn');
    rig.releaseLights([a]); rig.adoptLights([b]);
    expect(item(rig, 'pools').status).toBe('pass');
    expect(rig.adoptionSkips.map((x) => x.light)).not.toContain(b);
    warn.mockRestore();
  });
  it('clears pools once the skipped light leaves the scene', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
    const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
    rig.adoptLights([a, b]);
    scene.remove(b);
    expect(item(rig, 'pools').status).toBe('pass');
    warn.mockRestore();
  });

  it('reports takeover as a pass listing the calls used', () => {
    const { rig, scene } = makeTestRig();
    expect(item(rig, 'takeover').message).toMatch(/none/i);
    const door = mesh('door'); scene.add(door);
    rig.addActor(door); rig.adoptMaterials(door);
    const i = item(rig, 'takeover');
    expect(i.status).toBe('pass');
    expect(i.message).toMatch(/adoptMaterials/); expect(i.message).toMatch(/addActor/);
    expect(i.message).not.toMatch(/addLevel/);
    expect(i.fix).toBeNull();
  });

  it('reports levels as overhaul off without overhaul', () => {
    const i = item(makeTestRig().rig, 'levels');
    expect(i.status).toBe('pass');
    expect(i.message).toBe('overhaul off');
  });
  it('lists overhaul levels by name, pointing at actors', () => {
    const scene = new THREE.Scene();
    const house = new THREE.Group(); house.name = 'house'; house.add(mesh('walls')); scene.add(house);
    const i = item(makeTestRig({ scene, overhaul: true }).rig, 'levels');
    expect(i.status).toBe('pass');
    expect(i.message).toMatch(/house/);
    expect(i.fix).toMatch(/actors/);
  });
});

describe('auto shadows over time', () => {
  const scan = (rig) => { for (let i = 0; i < 60; i++) rig.update(1 / 60); };
  it('forgets a mesh the game removed from the scene on the next scan, and keeps the ones still there', () => {
    const { rig, scene } = makeTestRig();
    const spawned = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const stays = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(spawned, stays);
    rig.update(1 / 60);
    expect(rig.ledger.has(spawned, 'castShadow')).toBe(true);
    scene.remove(spawned);
    scan(rig);
    expect(rig.ledger.has(spawned, 'castShadow')).toBe(false);
    expect(rig.ledger.has(stays, 'castShadow')).toBe(true);
    // The toggle no longer writes into the removed mesh.
    spawned.castShadow = true;
    rig.setEnabled(false);
    expect(spawned.castShadow).toBe(true);
    expect(stays.castShadow).toBe(false);
  });
  it('keeps the records of a level mesh that is out of the scene until removeLevel', () => {
    const { rig, scene } = makeTestRig();
    const room = new THREE.Group(), wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    room.add(wall); scene.add(room);
    rig.update(1 / 60);
    rig.addLevel(room);
    scene.remove(room);
    scan(rig);
    expect(rig.ledger.has(wall, 'castShadow')).toBe(true);
  });
  it('gives shadows to a mesh that was transparent when first scanned once it turns opaque', () => {
    const { rig, scene } = makeTestRig();
    const glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ transparent: true }));
    scene.add(glass);
    rig.update(1 / 60);
    expect(glass.castShadow).toBe(false);
    glass.material.transparent = false;
    scan(rig);
    expect(glass.castShadow).toBe(true);
    expect(glass.receiveShadow).toBe(true);
  });
  it('restores original material and shadow flags before forgetting a removed mesh, and disposes orphaned kit materials', () => {
    const { rig, scene } = makeTestRig();
    const origGlass = new THREE.MeshStandardMaterial({ name: 'glass' });
    const pane = new THREE.Mesh(new THREE.BoxGeometry(), origGlass);
    const frame = new THREE.MeshStandardMaterial({ name: 'frame' });
    const origPond = new THREE.MeshStandardMaterial({ name: 'pond' });
    const multi = new THREE.Mesh(new THREE.BoxGeometry(), [frame, origPond]);
    const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(pane, multi, box);
    rig.update(1 / 60);
    const adopted = rig.adoptMaterials(scene);
    const kitMats = adopted.upgraded.map((u) => u.to);
    const disposeSpies = kitMats.map((m) => vi.spyOn(m, 'dispose'));
    expect(pane.material).not.toBe(origGlass);
    expect(multi.material[1]).not.toBe(origPond);
    expect(box.castShadow).toBe(true);

    // Game removes the meshes and a scan runs: original materials and flags must be restored before forgetting.
    scene.remove(pane, multi, box);
    scan(rig);
    expect(pane.material).toBe(origGlass);
    expect(pane.castShadow).toBe(false);
    expect(pane.receiveShadow).toBe(false);
    expect(multi.material[0]).toBe(frame);
    expect(multi.material[1]).toBe(origPond);
    expect(multi.castShadow).toBe(false);
    expect(multi.receiveShadow).toBe(false);
    expect(box.castShadow).toBe(false);
    expect(box.receiveShadow).toBe(false);
    for (const spy of disposeSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Re-adding the meshes later and toggling off or disposing leaves them with their original values.
    scene.add(pane, multi, box);
    scan(rig);
    expect(box.castShadow).toBe(true);
    rig.setEnabled(false);
    expect(pane.material).toBe(origGlass);
    expect(multi.material[1]).toBe(origPond);
    expect(box.castShadow).toBe(false);
    expect(box.receiveShadow).toBe(false);
    rig.dispose();
    expect(pane.material).toBe(origGlass);
    expect(box.castShadow).toBe(false);
  });
});

describe('dispose', () => {
  const gameScene = () => {
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight('#ffeedd', 2); sun.name = 'sun'; sun.position.set(3, 10, 2);
    const fill = new THREE.AmbientLight('#ffffff', 1); fill.name = 'fill';
    const lamp = new THREE.PointLight('#ffaa66', 5); lamp.name = 'lamp'; lamp.castShadow = true;
    const glassMaterial = new THREE.MeshStandardMaterial({ name: 'glass' });
    const window_ = new THREE.Mesh(new THREE.BoxGeometry(), glassMaterial); window_.name = 'window';
    const crate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); crate.name = 'crate';
    const room = new THREE.Group(); room.name = 'room';
    const wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); wall.name = 'wall';
    room.add(wall);
    scene.add(sun, fill, lamp, window_, crate, room);
    return { scene, sun, fill, lamp, glassMaterial, window_, crate, room, wall };
  };
  const snapshot = (g, renderer) => ({
    children: [...g.scene.children],
    all: (() => { const a = []; g.scene.traverse((o) => a.push(o)); return a; })(),
    environment: g.scene.environment, fogNode: g.scene.fogNode,
    sun: { colour: g.sun.color.getHex(), intensity: g.sun.intensity, position: g.sun.position.toArray(), castShadow: g.sun.castShadow, mapSize: g.sun.shadow.mapSize.x, target: g.sun.target, targetParent: g.sun.target.parent },
    fill: g.fill.intensity,
    lamp: { intensity: g.lamp.intensity, castShadow: g.lamp.castShadow, own: Object.getOwnPropertyDescriptor(g.lamp, 'intensity') },
    window: { material: g.window_.material, castShadow: g.window_.castShadow, receiveShadow: g.window_.receiveShadow },
    crate: { castShadow: g.crate.castShadow, receiveShadow: g.crate.receiveShadow },
    wall: { castShadow: g.wall.castShadow, merged: g.wall.userData.mergedShadow },
    toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure,
  });

  it('gives the game back its scene, lights, materials and renderer settings, and removes everything the kit added', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = gameScene();
    delete globalThis.__directedLighting;
    const renderer0 = { toneMapping: THREE.NoToneMapping, toneMappingExposure: 1 };
    const before = snapshot(g, renderer0);
    const { rig, renderer } = makeTestRig({ scene: g.scene, environment: null, debug: true });
    rig.adoptLights([g.lamp]);
    rig.adoptMaterials(g.window_);
    rig.addLevel(g.room);
    rig.addActor(g.crate);
    for (let i = 0; i < 2; i++) rig.update(1 / 60);
    expect(g.window_.material).not.toBe(g.glassMaterial);
    expect(g.fill.intensity).toBeCloseTo(0.35);
    const owned = [...rig.owned];
    expect(owned.length).toBeGreaterThan(0);
    expect(globalThis.__directedLighting).toBe(rig);

    rig.dispose();

    const after = snapshot(g, renderer);
    expect(after).toEqual({ ...before, toneMapping: renderer0.toneMapping, exposure: renderer0.toneMappingExposure });
    expect(after.all.filter((o) => owned.includes(o))).toEqual([]);
    expect(rig.owned.size).toBe(0);
    expect(globalThis.__directedLighting).toBeUndefined();
    rig.dispose(); // idempotent
    expect(snapshot(g, renderer)).toEqual(after);

    // A second rig on the same scene starts from the game's values: the fill is dimmed once.
    const second = makeTestRig({ scene: g.scene, environment: null }).rig;
    expect(g.fill.intensity).toBeCloseTo(0.35);
    second.dispose();
    expect(g.fill.intensity).toBe(1);
    warn.mockRestore();
  });

  it('leaves the game as it is when disposed while disabled', () => {
    const g = gameScene();
    const { rig } = makeTestRig({ scene: g.scene });
    rig.update(1 / 60);
    rig.setEnabled(false);
    g.crate.castShadow = true; // the game's own change while the kit is off
    rig.dispose();
    expect(g.crate.castShadow).toBe(true);
    expect(g.fill.intensity).toBe(1);
    expect(g.scene.children.map((o) => o.name)).toEqual(['sun', 'fill', 'lamp', 'window', 'crate', 'room']);
  });

  it('disposes every material created by adoptMaterials on rig.dispose() (both enabled and disabled)', () => {
    for (const disableFirst of [false, true]) {
      const { rig, scene } = makeTestRig();
      const glass = new THREE.MeshStandardMaterial({ name: 'glass' });
      const pond = new THREE.MeshStandardMaterial({ name: 'pond' });
      const frame = new THREE.MeshStandardMaterial({ name: 'frame' });
      const a = new THREE.Mesh(new THREE.BoxGeometry(), glass);
      const b = new THREE.Mesh(new THREE.BoxGeometry(), [frame, pond]);
      scene.add(a, b);
      const { upgraded } = rig.adoptMaterials(scene);
      expect(upgraded).toHaveLength(2);
      const spies = upgraded.map((u) => vi.spyOn(u.to, 'dispose'));
      if (disableFirst) rig.setEnabled(false);
      rig.dispose();
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
      expect(a.material).toBe(glass);
      expect(b.material[1]).toBe(pond);
    }
  });

  it('keeps adoptMaterials revertable after removeLevel(room) and frees kit materials on dispose()', () => {
    const { rig, scene } = makeTestRig();
    const room = new THREE.Group();
    const origGlass = new THREE.MeshStandardMaterial({ name: 'glass' });
    const pane = new THREE.Mesh(new THREE.BoxGeometry(), origGlass);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    room.add(wall, pane);
    scene.add(room);
    const { upgraded } = rig.adoptMaterials(room);
    const kitGlass = upgraded[0].to;
    const disposeSpy = vi.spyOn(kitGlass, 'dispose');
    rig.addLevel(room);
    rig.removeLevel(room);
    rig.setEnabled(false);
    expect(pane.material).toBe(origGlass);
    rig.setEnabled(true);
    expect(pane.material).toBe(kitGlass);
    rig.dispose();
    expect(pane.material).toBe(origGlass);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('disposes hourly grade 3D LUT textures on post.dispose() and post: node rig.dispose()', () => {
    const countLuts = (root) => {
      const luts = new Set(), seen = new Set(), stack = [root];
      while (stack.length) {
        const n = stack.pop();
        if (!n || !n.isNode || seen.has(n)) continue;
        seen.add(n);
        if (n.value && n.value.isData3DTexture) luts.add(n.value);
        if (typeof n.getChildren === 'function') stack.push(...n.getChildren());
      }
      return [...luts];
    };
    const kit = makeTestRig({ preset: 'low' }).rig;
    const kitLuts = countLuts(kit.post.pipeline.outputNode);
    expect(kitLuts.length).toBeGreaterThanOrEqual(3);
    const kitSpies = kitLuts.map((t) => vi.spyOn(t, 'dispose'));
    kit.dispose();
    for (const s of kitSpies) expect(s).toHaveBeenCalled();

    const nodeRig = makeTestRig({ post: 'node', preset: 'low' }).rig;
    const out = nodeRig.outputNode(vec4(0.5));
    const nodeLuts = countLuts(out);
    expect(nodeLuts.length).toBeGreaterThanOrEqual(3);
    const nodeSpies = nodeLuts.map((t) => vi.spyOn(t, 'dispose'));
    nodeRig.dispose();
    for (const s of nodeSpies) expect(s).toHaveBeenCalled();
  });

  it('defers prepareGLTF shadow writes while the rig is disabled', () => {
    const { rig, scene } = makeTestRig();
    rig.setEnabled(false);
    const prop = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(prop);
    rig.prepareGLTF(prop);
    expect(prop.castShadow).toBe(false);
    expect(prop.receiveShadow).toBe(false);
    rig.setEnabled(true);
    expect(prop.castShadow).toBe(true);
    expect(prop.receiveShadow).toBe(true);
  });
});

describe('CLI console error classification', () => {
  it('flags WebGPU, Dawn, Three.js and directed-lighting console errors', () => {
    expect(isLightingConsoleError('WebGPU validation error: color attachment bytes per sample (40) exceeds maxColorAttachmentBytesPerSample (32)')).toBe(true);
    expect(isLightingConsoleError('[Invalid RenderPipeline] is invalid. - While encoding [RenderPassEncoder]')).toBe(true);
    expect(isLightingConsoleError('Number of sampled textures (17) exceeds the maximum per stage (16)')).toBe(true);
    expect(isLightingConsoleError('Error while parsing WGSL: expected ;')).toBe(true);
    expect(isLightingConsoleError('THREE.WebGPURenderer: Shader failed to compile')).toBe(true);
    expect(isLightingConsoleError('directed-lighting: failed to init sky')).toBe(true);
    expect(isLightingConsoleError('unexpected error', 'http://localhost:5173/node_modules/three/build/three.webgpu.js')).toBe(true);
    expect(isLightingConsoleError('unexpected error', 'http://localhost:5173/node_modules/directed-lighting/src/post.js')).toBe(true);
  });
  it('ignores console errors unrelated to lighting or WebGPU', () => {
    expect(isLightingConsoleError('analytics: failed to send telemetry', 'http://localhost:5173/src/analytics.js')).toBe(false);
    expect(isLightingConsoleError('Failed to load resource: the server responded with a status of 404 (Not Found)', 'http://localhost:5173/api/profile')).toBe(false);
    expect(isLightingConsoleError('AuthError: session expired', 'http://localhost:5173/src/auth.js')).toBe(false);
    expect(isLightingConsoleError('AudioContext was not allowed to start', 'http://localhost:5173/src/audio.js')).toBe(false);
  });
});

describe('debug global', () => {
  it('exposes itself for headless checks only when asked', () => {
    delete globalThis.__directedLighting;
    makeTestRig();
    expect(globalThis.__directedLighting).toBeUndefined();
    const { rig } = makeTestRig({ debug: true });
    expect(globalThis.__directedLighting).toBe(rig);
    delete globalThis.__directedLighting;
  });
  it('exposes itself when the page query has dl-debug=1 (the default query is location.search)', () => {
    delete globalThis.__directedLighting;
    const { rig } = makeTestRig({ query: new URLSearchParams('dl-debug=1') });
    expect(globalThis.__directedLighting).toBe(rig);
    delete globalThis.__directedLighting;
  });
  it('keeps an existing global that already has a check function', () => {
    const own = { check() {} };
    globalThis.__directedLighting = own;
    makeTestRig({ debug: true });
    expect(globalThis.__directedLighting).toBe(own);
    delete globalThis.__directedLighting;
  });
});
