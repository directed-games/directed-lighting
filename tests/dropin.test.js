import { describe, it, expect } from 'vitest';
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
