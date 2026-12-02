import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { steadyShadow } from '../src/index.js';
import { makeTestRig } from './helpers/rig.js';

describe('steadyShadow filter and rig shadowFilter option', () => {
  it('installs 5x5 and 3x3 tent filterNode and preserves it across shadow.clone()', () => {
    const light = new THREE.DirectionalLight(0xffffff, 2);
    expect(steadyShadow(light, 5)).toBe(true);
    expect(typeof light.shadow.filterNode).toBe('function');

    const cloned = light.shadow.clone();
    expect(cloned.filterNode).toBe(light.shadow.filterNode);

    const light3 = new THREE.DirectionalLight(0xffffff, 2);
    expect(steadyShadow(light3, 3)).toBe(true);
    expect(typeof light3.shadow.filterNode).toBe('function');
    expect(light3.shadow.filterNode).not.toBe(light.shadow.filterNode);
    expect(light3.shadow.clone().filterNode).toBe(light3.shadow.filterNode);

    // Calling twice does not double-wrap clone
    expect(steadyShadow(light, 5)).toBe(true);
    expect(light.shadow.clone().filterNode).toBe(light.shadow.filterNode);

    // Handles null / light without shadow safely
    expect(steadyShadow(null)).toBe(false);
    expect(steadyShadow({})).toBe(false);
  });

  it('auto applies tent on MSAA and skips on TRAA; explicit tent/pcf overrides work', () => {
    const check = (queryStr, opts = {}) => {
      const { rig } = makeTestRig({ query: new URLSearchParams(queryStr), ...opts });
      const fn = rig.sky.sun.shadow.filterNode;
      rig.dispose();
      return fn;
    };

    expect(typeof check('g.aa=4-msaa')).toBe('function');
    expect(check('g.aa=traa') ?? null).toBe(null);
    expect(typeof check('g.aa=traa', { shadowFilter: 'tent' })).toBe('function');
    expect(check('g.aa=4-msaa', { shadowFilter: 'pcf' }) ?? null).toBe(null);
  });
});
