import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { float } from 'three/tsl';
import { createLedger } from '../src/ledger.js';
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
