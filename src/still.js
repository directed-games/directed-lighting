// Deterministic still-frame mode for repeatable before/after visual captures.
// Locks TSL `time` so animated shaders (wind, clouds, star twinkle, black hole, dust, grain)
// freeze at a fixed timestamp.
import { time } from 'three/tsl';

export const STILL = {
  at: 20, // frozen shader clock time (seconds)
  weather: 'haze',
  fade: 1e3, // large dt so smooth fades snap immediately to their end state
};

/** Locks TSL `time` to `at` when still mode is enabled (boolean or URLSearchParams with `?still=1`). */
export function createStill(queryOrEnabled, { at = STILL.at } = {}) {
  const on = typeof queryOrEnabled === 'boolean'
    ? queryOrEnabled
    : !!(queryOrEnabled && queryOrEnabled.has('still') && queryOrEnabled.get('still') !== '0');
  if (on) time.onRenderUpdate(() => at);
  return on;
}
