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

/**
 * Asynchronously pre-warms WebGPU render and compute pipelines behind a loading screen using
 * Three.js r187 `renderer.compileAsync()` and `renderer.compileComputeAsync()`, eliminating
 * mid-session shader compilation hitches. Gracefully no-ops on mock renderers or backends
 * without async compilation support.
 */
export async function prewarmPipelines(renderer, scene, camera, {
  computeNodes = [],
  onProgress = null,
} = {}) {
  const result = { renderCompiled: false, computeCompiled: 0, elapsedMs: 0 };
  if (!renderer) return result;
  const start = typeof performance !== 'undefined' ? performance.now() : 0;

  if (scene && camera && typeof renderer.compileAsync === 'function') {
    await renderer.compileAsync(scene, camera, null, onProgress);
    result.renderCompiled = true;
  }

  const nodes = (Array.isArray(computeNodes) ? computeNodes : [computeNodes]).filter(Boolean);
  if (nodes.length && typeof renderer.compileComputeAsync === 'function') {
    const backend = renderer.backend;
    if (!backend || backend.isWebGPUBackend) {
      await renderer.compileComputeAsync(nodes, onProgress);
      result.computeCompiled = nodes.length;
    }
  }

  result.elapsedMs = typeof performance !== 'undefined' ? performance.now() - start : 0;
  return result;
}
