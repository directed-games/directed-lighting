// Shader & pipeline warm-up helper:
// In WebGPU, materials compile on the first frame they enter the camera frustum (and can also
// trigger occlusion/prepass rebuilds). Disabling `frustumCulled` for the first `frames` frames
// under a loading overlay ensures every mesh compiles upfront with zero mid-walk hitches.

/**
 * Temporarily disables `frustumCulled` across `scene` for `frames` frames, restoring every modified
 * object automatically once `step()` has been called `frames` times.
 */
export function createWarmup(scene, { frames = 3 } = {}) {
  const warmed = [];
  scene.traverse((o) => {
    if (o.frustumCulled) {
      o.frustumCulled = false;
      warmed.push(o);
    }
  });
  let count = 0;
  let done = frames <= 0;
  if (done) {
    for (const o of warmed) o.frustumCulled = true;
    warmed.length = 0;
  }

  function finish() {
    if (done) return;
    for (const o of warmed) o.frustumCulled = true;
    warmed.length = 0;
    done = true;
  }

  return {
    get frames() { return frames; },
    get count() { return count; },
    get done() { return done; },
    get tracked() { return warmed.length; },
    /** Call once per rendered frame. Returns true on the frame warm-up completes. */
    step() {
      if (done) return false;
      count++;
      if (count >= frames) {
        finish();
        return true;
      }
      return false;
    },
    finish,
  };
}
