// Applies a lighting-volume sample to the shared state the demo host owns. Only the fields a scene opts
// into through `volumeEffects`: fog density and the indirect tint. It never reads `ambientScale` or
// `envIntensity`, and exposure is the meter's or the sky estimate's business, not this function's.

/**
 * @param {{ fogDensityScale?: number, indirectTint?: string, indirectIntensity?: number }} sample A `createLightingVolumes().sample()` result.
 * @param {{ sky: { uniforms?: { fogScale?: { value: number } } }, ctx: { probeTint: { value: { set(c: any): any, multiplyScalar(s: number): any } } }, baseFogScale?: number }} target
 */
export function applyVolumeSample(sample, { sky, ctx, baseFogScale = 1 }) {
  if (sky.uniforms && sky.uniforms.fogScale) {
    sky.uniforms.fogScale.value = baseFogScale * (sample.fogDensityScale ?? 1);
  }
  const tint = sample.indirectTint ?? '#ffffff';
  const intensity = sample.indirectIntensity ?? 1;
  if ((tint !== '#ffffff' || intensity !== 1) && ctx.probeTint && ctx.probeTint.value) {
    ctx.probeTint.value.set(tint).multiplyScalar(intensity);
  }
}
