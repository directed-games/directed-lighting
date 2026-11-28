// Adds RGB color tinting to Three.js r187 `LightProbeGrid`.
// LightProbeGrid takes a scalar intensity with no color, so dynamic time-of-day shifts cannot tint probes.
// Wrapping `LightProbeGrid.prototype._lightNode.prototype.setup` multiplies `_intensity` by `probeTint`
// while leaving `update()` free to write scalar brightness.
//
// Compatibility note: relies on Three.js r187's `LightProbeGrid.prototype._lightNode` and `_intensity`.
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { defaultContext } from './context.js';

export const probeTint = defaultContext.probeTint;

let patched = false;

/** Installs the LightProbeGrid tint patch once (idempotent). */
export function installProbeTintPatch(tintUniform = defaultContext.probeTint) {
  if (patched) return true;
  const GridNode = LightProbeGrid && LightProbeGrid.prototype && LightProbeGrid.prototype._lightNode;
  if (!GridNode || !GridNode.prototype || typeof GridNode.prototype.setup !== 'function') return false;
  const originalSetup = GridNode.prototype.setup;
  GridNode.prototype.setup = function (builder) {
    const own = this._intensity;
    if (!own || !own.isNode) return originalSetup.call(this, builder);
    const activeTint = (this.light && this.light.userData && this.light.userData.probeTint) || tintUniform;
    return originalSetup.call(Object.create(this, { _intensity: { value: own.mul(activeTint) } }), builder);
  };
  patched = true;
  return true;
}

installProbeTintPatch(defaultContext.probeTint);

/** Sets the normalized RGB tint from an hour's ambient color `rgb` and luminance `level`. */
export function setProbeTint(rgb, level, { context: ctx = defaultContext } = {}) {
  if (level > 1e-4) {
    ctx.probeTint.value.setRGB(rgb[0] / level, rgb[1] / level, rgb[2] / level);
  } else {
    ctx.probeTint.value.setRGB(1, 1, 1);
  }
}
