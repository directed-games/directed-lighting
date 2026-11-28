// Sub-native rendering and AMD FidelityFX Super Resolution 1 (FSR 1: EASU + RCAS) helpers
// plus negative mip-bias installation so textures remain sharp when rendering below native resolution.
//
// FSR 1 itself is Three.js's port (`three/addons/tsl/display/FSR1Node.js`, MIT):
//   Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
import { context, dFdx, dFdy, uv } from 'three/tsl';
import { defaultContext } from './context.js';

export const UPSCALE = {
  sharpness: 0.25, // RCAS: 0 sharpest, 2 none
};

/**
 * Resolves render scale and RCAS sharpness from a quality preset and optional URLSearchParams
 * (`?scale=`, `?sharp=`, `?fsr=0`, `?rcas=1`).
 */
export function upscaleSettings(quality = {}, query = null) {
  let scale = quality.renderScale ?? 1;
  if (query && query.has('scale')) scale = Math.min(1, Math.max(0.25, +query.get('scale') || 1));
  if (query && query.get('fsr') === '0') scale = 1;
  const sharpness = query && query.has('sharp')
    ? Math.min(2, Math.max(0, +query.get('sharp')))
    : (quality.rcas ?? UPSCALE.sharpness);
  const rcas = scale < 1 || !!(query && query.get('rcas') === '1');
  return { scale, sharpness, fsr: rcas, mipBias: scale < 1 ? Math.log2(scale) : 0 };
}

/** Default mip bias uniforms (from `defaultContext.mip`). */
export const mip = defaultContext.mip;

/**
 * Installs a negative mip bias of `log2(scale)` on every mesh texture read through `renderer.contextNode`
 * and updates `ctx.mip.scale` / `ctx.mip.bias` for custom TSL texture reads.
 * With `ledger`, the `contextNode` write goes through it, so a rig's before/after toggle reverts it.
 */
export function applyMipBias(renderer, scale, { context: ctx = defaultContext, ledger = null } = {}) {
  const m = ctx.mip;
  m.scale.value = scale < 1 ? scale : 1;
  m.bias.value = scale < 1 ? Math.log2(scale) : 0;
  if (scale >= 1) return;
  const getTextureGradient = (textureNode) => {
    const at = uv(textureNode.value && textureNode.value.channel ? textureNode.value.channel : 0);
    return [dFdx(at).mul(m.scale), dFdy(at).mul(m.scale)];
  };
  const next = context({
    ...(renderer.contextNode && renderer.contextNode.value ? renderer.contextNode.value : {}),
    getTextureGradient,
  });
  if (ledger) ledger.set(renderer, 'contextNode', next);
  else renderer.contextNode = next;
}
