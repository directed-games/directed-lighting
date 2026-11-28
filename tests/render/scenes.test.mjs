// Render smoke test: loads every demo scene in a real WebGPU browser and fails on any console error,
// uncaught exception, or failed request. The unit tests build node graphs without a GPU, so shader
// compile failures and WebGPU validation errors are only visible here.
//
// Run with `npm run test:render`. Needs Google Chrome with WebGPU; set SMOKE_HEADED=1 to watch it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FRAMES = 45;
const START_TIMEOUT = 45_000;

// Every scene runs at the default `high` preset; one scene also runs the presets that take
// different pipeline branches (MSAA + FXAA, no cascades, native-resolution TRAA) and the optional
// screen-space passes, which add G-buffer attachments to the scene pass.
const CASES = [
  ['fog-monolith', 'high'],
  ['cathedral', 'high'],
  ['neon-alley', 'high'],
  ['gallery', 'high'],
  ['oasis', 'high'],
  ['gallery', 'low'],
  ['gallery', 'medium'],
  ['gallery', 'ultra'],
  ['gallery', 'high', 'g.ssgi=half-resolution'],
  ['gallery', 'high', 'g.ssr=half-resolution'],
  ['gallery', 'high', 'g.ssgi=half-resolution&g.ssr=half-resolution&g.motionBlur=on'],
];

let server, browser, origin;

before(async () => {
  server = await createServer({ root: resolve(ROOT, 'demo'), configFile: resolve(ROOT, 'vite.config.js'), logLevel: 'silent', server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await chromium.launch({
    channel: 'chrome',
    headless: !process.env.SMOKE_HEADED,
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

/** Opens the demo with `query`, collecting every console error, uncaught exception and failed request. */
async function openDemo(query) {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const problems = [];
  page.on('console', (m) => {
    const text = m.text().replace(/\s+/g, ' ').slice(0, 300);
    // Failed requests are reported with their URL by the response listener below.
    if (m.type() === 'error' && !text.startsWith('Failed to load resource')) problems.push(text);
    // three.js announces removed and deprecated APIs as warnings; they become breakages on upgrade.
    if (m.type() === 'warning' && /deprecated|has been removed/i.test(text)) problems.push(`warning: ${text}`);
  });
  page.on('pageerror', (e) => problems.push(`uncaught: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) problems.push(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.goto(`${origin}/?${query}`);
  assert.ok(await page.evaluate(() => !!navigator.gpu), 'this Chrome has no WebGPU (navigator.gpu is missing)');
  await page.waitForFunction(() => window.__directedLighting || /Failed/.test(document.getElementById('status')?.textContent || ''), null, { timeout: START_TIMEOUT });
  const status = await page.evaluate(() => (window.__directedLighting ? null : document.getElementById('status').textContent));
  assert.equal(status, null, `demo failed to start: ${status}`);
  return { page, problems: () => [...new Set(problems)] };
}

/** Resolves in the page after `frames` animation frames. */
const renderFrames = (page, frames) => page.evaluate(async (n) => {
  await new Promise((done) => { let i = 0; const tick = () => (++i < n ? requestAnimationFrame(tick) : done()); requestAnimationFrame(tick); });
}, frames);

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

/** Mean luma (0–255) of the presented frame, read back through a small 2D canvas. */
const meanLuma = (page) => page.evaluate(() => new Promise((done) => {
  // Registered after the demo's animation loop, so this runs once the frame has been rendered
  // and before it is presented, while the WebGPU canvas can still be copied.
  requestAnimationFrame(() => {
    const probe = document.createElement('canvas');
    probe.width = 96; probe.height = 60;
    const ctx = probe.getContext('2d');
    ctx.drawImage(window.__directedLighting.renderer.domElement, 0, 0, probe.width, probe.height);
    const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    done(sum / (data.length / 4));
  });
}));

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
