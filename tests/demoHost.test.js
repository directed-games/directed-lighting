import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { QUALITY_PRESETS, SETTINGS, optionId, withSettings } from '../src/quality.js';
import { SCENES } from '../demo/scenes/index.js';
import { resolveSceneOptions } from '../demo/host/sceneOptions.js';
import { assetPaths, createAssetLoader, AssetMissingError } from '../demo/assets.js';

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
