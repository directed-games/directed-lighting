// Adaptive Quality / Dynamic Resolution Scaler for WebGPU render pipelines.
// Monitors rolling frame intervals and smoothly adjusts render scale (and optional volumetric/AO scales)
// to hold a target frame rate (e.g. 60 or 120 fps) without jitter or oscillation.
import { applyMipBias } from './upscale.js';
import { defaultContext } from './context.js';

export const AUTOSCALER_DEFAULTS = {
  targetFps: 60,
  minScale: 0.5,
  maxScale: 1.0,
  stepDown: 0.05,
  stepUp: 0.02,
  windowSize: 24,
  cooldownMs: 750,
  highWaterRatio: 1.12,
  lowWaterRatio: 0.80,
};

/**
 * Creates a dynamic resolution auto-scaler.
 * Call `scaler.sample(dtMs, nowMs)` once per frame; when enabled, it automatically adjusts
 * `post.scenePass.setResolutionScale(scale)` and updates texture mip bias to match.
 */
export function createAutoScaler({
  post = null,
  renderer = null,
  initialScale = null,
  targetFps = AUTOSCALER_DEFAULTS.targetFps,
  minScale = AUTOSCALER_DEFAULTS.minScale,
  maxScale = AUTOSCALER_DEFAULTS.maxScale,
  stepDown = AUTOSCALER_DEFAULTS.stepDown,
  stepUp = AUTOSCALER_DEFAULTS.stepUp,
  windowSize = AUTOSCALER_DEFAULTS.windowSize,
  cooldownMs = AUTOSCALER_DEFAULTS.cooldownMs,
  highWaterRatio = AUTOSCALER_DEFAULTS.highWaterRatio,
  lowWaterRatio = AUTOSCALER_DEFAULTS.lowWaterRatio,
  enabled = false,
  onScaleChange = null,
  context: ctx = defaultContext,
  ledger = null,
} = {}) {
  let isEnabled = !!enabled;
  let fpsTarget = Math.max(15, targetFps);
  let currentScale = initialScale != null
    ? Math.min(maxScale, Math.max(minScale, initialScale))
    : (post && post.upscale && post.upscale.scale ? post.upscale.scale : maxScale);

  const history = [];
  let lastAdjust = -Infinity;
  let adjustments = 0;

  function applyScale(nextScale) {
    const clamped = Math.round(Math.min(maxScale, Math.max(minScale, nextScale)) * 100) / 100;
    if (Math.abs(clamped - currentScale) < 1e-4) return false;
    currentScale = clamped;
    adjustments++;
    if (post && post.scenePass && typeof post.scenePass.setResolutionScale === 'function') {
      post.scenePass.setResolutionScale(currentScale);
    }
    if (post && post.upscale) {
      post.upscale.scale = currentScale;
    }
    if (renderer) {
      applyMipBias(renderer, currentScale, { context: ctx, ledger });
    }
    if (onScaleChange) onScaleChange(currentScale);
    return true;
  }

  return {
    get enabled() { return isEnabled; },
    get scale() { return currentScale; },
    get targetFps() { return fpsTarget; },
    get adjustments() { return adjustments; },

    setEnabled(on) {
      isEnabled = !!on;
      history.length = 0;
    },

    setTargetFps(fps) {
      fpsTarget = Math.max(15, +fps || 60);
      history.length = 0;
    },

    setScale(s) {
      return applyScale(s);
    },

    /**
     * Feeds one frame interval (`dtMs` in milliseconds). When optional `gpuMs` is supplied (from GPU
     * timestamp queries) alongside `budgetMs`, scaling tracks GPU time and ignores CPU-only spikes.
     */
    sample(dtMs, nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()), { gpuMs = null, budgetMs: overrideBudgetMs = null } = {}) {
      const measured = gpuMs != null && gpuMs > 0 && Number.isFinite(gpuMs) ? gpuMs : dtMs;
      if (!isEnabled || !(measured > 0 && measured < 500)) return currentScale;
      history.push(measured);
      if (history.length > windowSize) history.shift();
      if (history.length < Math.min(windowSize, 8)) return currentScale;
      if (nowMs - lastAdjust < cooldownMs) return currentScale;

      const sorted = [...history].sort((a, b) => a - b);
      const avg = history.reduce((s, v) => s + v, 0) / history.length;
      const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))];
      const metric = avg * 0.65 + p90 * 0.35;
      const budgetMs = overrideBudgetMs != null ? Math.max(1, overrideBudgetMs) : 1000 / fpsTarget;

      if (metric > budgetMs * highWaterRatio && currentScale > minScale) {
        if (applyScale(currentScale - stepDown)) {
          lastAdjust = nowMs;
          history.length = 0;
        }
      } else if (metric < budgetMs * lowWaterRatio && currentScale < maxScale) {
        if (applyScale(currentScale + stepUp)) {
          lastAdjust = nowMs;
          history.length = 0;
        }
      }
      return currentScale;
    },

    stats() {
      const avgMs = history.length ? history.reduce((s, v) => s + v, 0) / history.length : 0;
      return {
        enabled: isEnabled,
        scale: currentScale,
        targetFps: fpsTarget,
        avgMs: Math.round(avgMs * 100) / 100,
        adjustments,
      };
    },
  };
}
