import { withSettings } from '../../src/index.js';

// Resolves the per-scene host options from a scene's META. Every field is
// opt-in; a scene with none of them gets exactly what withSettings gives.
export function resolveSceneOptions(sceneMeta, preset, query) {
  const { quality, changed } = withSettings({ ...preset, ...(sceneMeta.quality || {}) }, query);
  const meter = sceneMeta.exposureMeter;
  return {
    quality,
    changed,
    sky: sceneMeta.sky || {},
    daylight: sceneMeta.daylight || {},
    tourSweep: sceneMeta.tourSweep !== false,
    exposureMeter: meter && meter.enabled !== false && query.get('meter') !== '0'
      ? { enabled: true, ...(meter === true ? {} : meter) }
      : null,
    volumeEffects: sceneMeta.volumeEffects === true,
  };
}
