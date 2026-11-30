// Re-bake scheduler for a scene's bounce (probe grid) and reflection probe as the hour moves.
//
// A grid baked at one hour holds that hour's light. When the hour has moved by `threshold` or more since
// the last bake, a new bake starts once the hour has stopped changing for `settle` seconds, or, while it
// keeps changing (a slider drag, `?day=`), once `minInterval` seconds have passed since the last bake
// finished. The bake is progressive: `batch` probes per update. A bake in progress always runs to the
// end, so an hour that never stops changing still converges instead of restarting forever.

/** Distance between two hours on the 24-hour circle. */
const hourDistance = (a, b) => {
  const d = Math.abs(a - b) % 24;
  return Math.min(d, 24 - d);
};

/**
 * @param {object} options
 * @param {{ reset(): void, step(n: number): boolean, done: boolean }} options.bake Progressive bake (a probe manager).
 * @param {() => void} options.capture Runs after each finished bake (reflection capture and rebinding).
 * @param {number} [options.threshold] Hours the hour must move from the baked hour before a re-bake.
 * @param {number} [options.settle] Seconds the hour must hold still before a re-bake starts.
 * @param {number} [options.minInterval] Seconds after a finished bake before a re-bake may start while the hour still moves.
 * @param {number} [options.batch] Probes baked per update.
 */
export function createBounceScheduler({ bake, capture, threshold = 0.25, settle = 0.4, minInterval = 2, batch = 12 }) {
  let baking = false;
  let bakes = 0;
  let bakedHour = null;
  let bakeHour = null; // hour the bake in progress started at
  let lastHour = null;
  let stillFor = 0; // seconds the hour has not changed
  let sinceBake = 0; // seconds since the last bake finished

  function finish() {
    capture();
    baking = false;
    bakedHour = bakeHour;
    bakes++;
    sinceBake = 0;
  }

  return {
    update(seconds, hour) {
      if (baking) {
        bake.step(batch);
        if (bake.done) finish();
        return;
      }
      if (hour !== lastHour) { lastHour = hour; stillFor = 0; } else stillFor += seconds;
      sinceBake += seconds;
      if (bakedHour !== null && hourDistance(hour, bakedHour) < threshold) return;
      if (stillFor < settle && sinceBake < minInterval) return;
      bake.reset();
      baking = true;
      bakeHour = hour;
      bake.step(batch);
      if (bake.done) finish();
    },
    force(hour) {
      bake.reset();
      bakeHour = hour;
      lastHour = hour;
      stillFor = 0;
      for (let guard = 0; !bake.done && guard < 100000; guard++) {
        if (!bake.step(batch)) break;
      }
      finish();
    },
    get baking() { return baking; },
    get bakes() { return bakes; },
    get bakedHour() { return bakedHour; },
  };
}
