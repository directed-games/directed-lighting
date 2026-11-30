// Render smoke test: loads every demo scene in a real WebGPU browser and fails on any console error,
// uncaught exception, or failed request. The unit tests build node graphs without a GPU, so shader
// compile failures and WebGPU validation errors are only visible here.
//
// Run with `npm run test:render`. Needs Google Chrome with WebGPU; set SMOKE_HEADED=1 to watch it.
// The server, browser and readback helpers live in harness.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopHarness, openPage, renderFrames, meanLuma } from './harness.mjs';

const FRAMES = 45;

// Every scene runs at the default `high` preset; one scene also runs the presets that take
// different pipeline branches (MSAA + FXAA, no cascades, native-resolution TRAA) and the optional
// screen-space passes, which add G-buffer attachments to the scene pass.
const CASES = [
  ['fog-monolith', 'high'],
  ['cathedral', 'high'],
  ['neon-alley', 'high'],
  ['gallery', 'high'],
  ['field-glb', 'high'],
  ['gallery', 'low'],
  ['gallery', 'medium'],
  ['gallery', 'ultra'],
  ['gallery', 'high', 'g.ssgi=half-resolution'],
  ['gallery', 'high', 'g.ssr=half-resolution'],
  ['gallery', 'high', 'g.ssgi=half-resolution&g.ssr=half-resolution&g.motionBlur=on'],
  ['gallery', 'high', 'sky=physical'],
  ['gallery', 'high', 'froxel=1'],
  ['gallery', 'high', 'g.vxgi=64-voxels'],
  ['gallery', 'high', 'g.aa=temporal-upscale-taau'],
  ['gallery', 'high', 'g.ssr=stochastic-ggx-denoise'],
  ['gallery', 'high', 'overlay=false-color'],
  ['gallery', 'high', 'debug=pbr-validator'],
  ['gallery', 'high', 'tone=neutral'],
  ['fog-monolith', 'ultra'],
  ['cathedral', 'high', 'g.godrays=shadow-map-raymarched&g.cascades=one-map'],
];

before(startHarness);
after(stopHarness);

/** Opens the demo's index page with `query`. */
const openDemo = (query) => openPage('/', query);

for (const [sceneId, quality, extra = ''] of CASES) {
  test(`${sceneId} renders at ${quality}${extra ? ` with ${extra}` : ''} with no errors`, async () => {
    const { page, problems } = await openDemo(`scene=${sceneId}&quality=${quality}&still=1${extra ? `&${extra}` : ''}`);
    try {
      await renderFrames(page, FRAMES);
      // Validation errors are delivered asynchronously after the frame that caused them.
      await page.waitForTimeout(500);
      const state = await page.evaluate(() => ({ sceneId: window.__directedLighting.sceneId, drawCalls: window.__directedLighting.audit().lastFrame.drawCalls }));
      assert.equal(state.sceneId, sceneId);
      assert.ok(state.drawCalls > 0, 'no draw calls in the last frame');
      assert.deepEqual(problems(), []);
    } finally {
      await page.close();
    }
  });
}

test('auto-exposure stays within its gain limits while the day cycle is stopped', async () => {
  // No `still=1`: eye adaptation needs a running clock. The demo's day cycle is stopped by default.
  const { page } = await openDemo('scene=gallery&quality=low');
  try {
    const base = await page.evaluate(() => {
      const dl = window.__directedLighting;
      dl.autoExposure.setEnabled(true);
      return dl.renderer.toneMappingExposure;
    });
    await renderFrames(page, 90);
    const ratio = await page.evaluate((from) => window.__directedLighting.renderer.toneMappingExposure / from, base);
    // The demo clamps adaptation to 0.75–1.55x.
    assert.ok(ratio > 0.7 && ratio < 1.6, `exposure changed by ${ratio}x after 90 frames`);
    // It must also have adapted: a frame clock stuck at zero would leave exposure untouched.
    assert.ok(Math.abs(ratio - 1) > 0.01, `exposure did not adapt (ratio ${ratio})`);
  } finally {
    await page.close();
  }
});

test('screen-space reflections add light and never darken the frame', async () => {
  const lumaOf = async (extra) => {
    const { page } = await openDemo(`scene=gallery&quality=high&still=1${extra}`);
    try {
      await renderFrames(page, FRAMES);
      return await meanLuma(page);
    } finally {
      await page.close();
    }
  };
  const without = await lumaOf('');
  const withSSR = await lumaOf('&g.ssr=half-resolution');
  assert.ok(without > 20, `baseline frame is nearly black (mean luma ${without.toFixed(1)}); readback failed?`);
  assert.ok(withSSR >= without * 0.98, `mean luma fell from ${without.toFixed(1)} to ${withSSR.toFixed(1)} with SSR on`);
});
