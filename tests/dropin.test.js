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
