import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { QUALITY_PRESETS, SETTINGS, optionId, withSettings } from '../src/quality.js';
import { SCENES } from '../demo/scenes/index.js';
import { resolveSceneOptions } from '../demo/host/sceneOptions.js';
import { assetPaths, createAssetLoader, AssetMissingError } from '../demo/assets.js';
import { createBounceScheduler } from '../demo/host/bounce.js';
import { applyVolumeSample } from '../demo/host/volumes.js';
import { createLightingContext } from '../src/index.js';
import { THE_ROOM_META } from '../demo/scenes/theRoom.js';
import { ROOM_KEY_OVERRIDES } from '../demo/scenes/theRoomLayout.js';
import { DAY } from '../src/index.js';

const manifest = JSON.parse(readFileSync(new URL('../demo/assets.manifest.json', import.meta.url), 'utf8'));

describe('demo asset loader', () => {
  it('resolves a model and a texture set to asset-relative paths', () => {
    expect(assetPaths(manifest, 'metal_office_desk').gltf).toBe('models/metal_office_desk/metal_office_desk_1k.gltf');
    const t = assetPaths(manifest, 'painted_plaster_wall');
    expect([t.diff, t.nor, t.arm].every((p) => p.startsWith('textures/painted_plaster_wall/'))).toBe(true);
  });
  it('names the id and the fix for an asset that is not in the manifest', () => {
    expect(() => assetPaths(manifest, 'nope')).toThrow(/Missing demo asset "nope".*npm run assets/);
  });
  it('rejects with the fix when a file fails to load', async () => {
    const failing = { loadAsync: async () => { throw new Error('404'); } };
    const loader = createAssetLoader({ manifest, gltfLoader: failing, textureLoader: failing });
    await expect(loader.model('metal_office_desk')).rejects.toThrow(/metal_office_desk_1k\.gltf.*npm run assets/);
    await expect(loader.textureSet('red_brick_03')).rejects.toBeInstanceOf(AssetMissingError);
  });
  it('loads a texture set with the right colour spaces, wrapping and repeat', async () => {
    const textureLoader = { loadAsync: async () => ({ isTexture: true, repeat: { set(x, y) { this.x = x; this.y = y; } } }) };
    const loader = createAssetLoader({ manifest, gltfLoader: {}, textureLoader });
    const set = await loader.textureSet('red_brick_03', { repeat: 3 });
    expect(set.map.colorSpace).toBe('srgb');
    expect(set.normalMap.colorSpace).toBe('');
    expect(set.armMap.colorSpace).toBe('');
    expect(set.armMap.wrapS).toBe(1000);
    expect(set.map.repeat.x).toBe(3);
    expect(set.map.anisotropy).toBe(8);
  });
  it('returns the glTF scene for a model', async () => {
    const scene = { isGroup: true };
    const loader = createAssetLoader({ manifest, gltfLoader: { loadAsync: async (u) => ({ scene, u }) }, textureLoader: {} });
    expect(await loader.model('metal_office_desk')).toBe(scene);
  });
});

describe('demo scene options', () => {
  const q = (s) => new URLSearchParams(s);
  it('gives a scene with no overrides exactly what withSettings gives', () => {
    for (const s of SCENES.filter((x) => !x.quality && !x.sky && !x.daylight)) {
      const o = resolveSceneOptions(s, QUALITY_PRESETS.high, q(''));
      expect(o.quality).toEqual(withSettings(QUALITY_PRESETS.high, q('')).quality);
      expect(o).toMatchObject({ sky: {}, daylight: {}, tourSweep: true, exposureMeter: null, volumeEffects: false });
    }
  });
  it('applies a scene quality override on every preset', () => {
    for (const name of ['low', 'medium', 'high', 'ultra']) {
      const o = resolveSceneOptions({ quality: { cascades: 1, shadowReach: 14 } }, QUALITY_PRESETS[name], q(''));
      expect(o.quality.cascades).toBe(1);
      expect(o.quality.shadowReach).toBe(14);
    }
  });
  it('lets an explicit URL setting win over the scene', () => {
    const two = SETTINGS.find((s) => s.key === 'cascades').options.find(([, v]) => v.cascades === 2);
    const o = resolveSceneOptions({ quality: { cascades: 1 } }, QUALITY_PRESETS.high, q(`g.cascades=${optionId(two[0])}`));
    expect(o.quality.cascades).toBe(2);
    expect(o.changed).toContain('cascades');
  });
  it('turns the meter off with ?meter=0 and on with defaults for true', () => {
    expect(resolveSceneOptions({ exposureMeter: true }, QUALITY_PRESETS.high, q('')).exposureMeter).toEqual({ enabled: true });
    expect(resolveSceneOptions({ exposureMeter: { maxGain: 3 } }, QUALITY_PRESETS.high, q('meter=0')).exposureMeter).toBeNull();
  });
});

describe('demo volume effects', () => {
  const q = (s) => new URLSearchParams(s);
  it('treats exposureMeter: { enabled: false } as off', () => {
    expect(resolveSceneOptions({ exposureMeter: { enabled: false, maxGain: 3 } }, QUALITY_PRESETS.high, q('')).exposureMeter).toBeNull();
  });
  it('pins every Room day-key override to an hour DAY.keys has (an unmatched one is dropped silently)', () => {
    const hours = DAY.keys.map((k) => k.hour);
    for (const h of Object.keys(ROOM_KEY_OVERRIDES).map(Number)) expect(hours).toContain(h);
  });
  it('asks The Room for the meter and volume effects', () => {
    expect(THE_ROOM_META.exposureMeter).toEqual({ minGain: 0.35, maxGain: 3.0, targetLuma: 0.12 });
    expect(THE_ROOM_META.volumeEffects).toBe(true);
  });
  it('scales fog from the scene base and leaves the tint alone for a neutral sample', () => {
    const sky = { uniforms: { fogScale: { value: 1 } } }, ctx = createLightingContext();
    const before = ctx.probeTint.value.clone();
    applyVolumeSample({ fogDensityScale: 0.2, indirectTint: '#ffffff', indirectIntensity: 1 }, { sky, ctx, baseFogScale: 2 });
    expect(sky.uniforms.fogScale.value).toBeCloseTo(0.4);
    expect(ctx.probeTint.value.equals(before)).toBe(true);
  });
  it('applies an indirect tint and intensity', () => {
    const sky = { uniforms: { fogScale: { value: 1 } } }, ctx = createLightingContext();
    applyVolumeSample({ indirectTint: '#ff8000', indirectIntensity: 0.5 }, { sky, ctx });
    expect(ctx.probeTint.value.r).toBeCloseTo(0.5);
  });
});

describe('bounce re-bake scheduler', () => {
  const fakeBake = (steps) => {
    let left = 0;
    return {
      reset: vi.fn(() => { left = steps; }),
      step: vi.fn(() => { left -= 1; return true; }),
      get done() { return left <= 0; },
    };
  };
  const make = () => {
    const bake = fakeBake(3);
    const capture = vi.fn();
    return { s: createBounceScheduler({ bake, capture }), bake, capture };
  };
  /** Calls `s.update(0.1, hourAt(i))` for each 0.1 s step of `seconds`. */
  const run = (s, seconds, hourAt) => {
    for (let i = 0; i < Math.round(seconds / 0.1); i++) s.update(0.1, hourAt(i));
  };

  it('force bakes and captures synchronously', () => {
    const { s, capture } = make();
    s.force(16.5);
    expect([s.bakes, s.baking, s.bakedHour]).toEqual([1, false, 16.5]);
    expect(capture).toHaveBeenCalledTimes(1);
  });
  it('does nothing while the hour stays within the threshold', () => {
    const { s } = make(); s.force(16.5);
    run(s, 10, () => 16.6);
    expect(s.bakes).toBe(1);
  });
  it('re-bakes once the hour has moved and settled', () => {
    const { s, capture } = make(); s.force(16.5);
    run(s, 0.3, () => 21.5);
    expect(s.baking).toBe(false); // not settled for 0.4 s yet
    run(s, 1, () => 21.5);
    expect([s.bakes, s.bakedHour, s.baking]).toEqual([2, 21.5, false]);
    expect(capture).toHaveBeenCalledTimes(2);
  });
  it('never restarts a bake in progress', () => {
    const { s, bake } = make(); s.force(16.5); bake.reset.mockClear();
    run(s, 0.5, () => 21.5); // settled, bake started
    expect(s.baking).toBe(true);
    s.update(0.1, 3); s.update(0.1, 9); // hour jumps mid-bake
    expect(bake.reset).toHaveBeenCalledTimes(1);
  });
  it('rate-limits while the hour keeps changing', () => {
    const { s } = make(); s.force(0);
    run(s, 10, (i) => (i * 0.05) % 24); // never settles
    expect(s.bakes - 1).toBeGreaterThanOrEqual(2);
    expect(s.bakes - 1).toBeLessThanOrEqual(5); // 10 s / minInterval 2 s
  });
  it('treats 23.9 and 0.1 as 0.2 apart', () => {
    const { s } = make(); s.force(23.9);
    run(s, 10, () => 0.1);
    expect(s.bakes).toBe(1);
  });
});
