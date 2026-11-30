// Shared render-test harness: one Vite server over `demo/` and one WebGPU-capable Google Chrome per
// test file, pages that collect every console error, and frame readback helpers.
//
// Set SMOKE_HEADED=1 to watch the browser.
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const START_TIMEOUT = 45_000;

let server = null;
let browser = null;
let origin = null;

/** The `http://127.0.0.1:<port>` the Vite server listens on (after startHarness). */
export const harnessOrigin = () => origin;

/** Starts Vite on a free port over `demo/` and launches Google Chrome with WebGPU. */
export async function startHarness() {
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    throw new Error('Render tests need playwright-core: run `npm ci` (or `npm install`). Cause: playwright-core does not resolve from this checkout; it is a dev dependency, so it is missing when dependencies were installed with --omit=dev or not at all.');
  }
  server = await createServer({ root: resolve(ROOT, 'demo'), configFile: resolve(ROOT, 'vite.config.js'), logLevel: 'silent', server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await chromium.launch({
    channel: 'chrome',
    headless: !process.env.SMOKE_HEADED,
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
}

/** Closes the browser and the Vite server. Safe to call after a failed start. */
export async function stopHarness() {
  if (browser) await browser.close();
  if (server) await server.close();
  browser = null;
  server = null;
  origin = null;
}

/**
 * Opens `path?query`, collecting every console error, uncaught exception, failed request, and three.js
 * deprecation warning, and waits until `window[ready]` is set. The demo's index page reports a failed
 * start in `#status`; any page fails fast on an uncaught exception before it is ready. `viewport` sets
 * the page size (960x600 by default, which the measured region rectangles assume).
 */
export async function openPage(path, query = '', { ready = '__directedLighting', beforeLoad, viewport = { width: 960, height: 600 } } = {}) {
  const page = await browser.newPage({ viewport });
  const problems = [];
  let failStart;
  const startFailed = new Promise((_, reject) => { failStart = reject; });
  startFailed.catch(() => {});
  page.on('console', (m) => {
    const text = m.text().replace(/\s+/g, ' ').slice(0, 300);
    // Failed requests are reported with their URL by the response listener below.
    if (m.type() === 'error' && !text.startsWith('Failed to load resource')) problems.push(text);
    // three.js announces removed and deprecated APIs as warnings; they become breakages on upgrade.
    if (m.type() === 'warning' && /deprecated|has been removed/i.test(text)) problems.push(`warning: ${text}`);
  });
  page.on('pageerror', (e) => {
    problems.push(`uncaught: ${e.message}`);
    failStart(new Error(`${path} threw before it was ready: ${e.message}`));
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) problems.push(`HTTP ${r.status()} ${r.url()}`);
  });
  try {
    if (beforeLoad) await beforeLoad(page);
    await page.goto(`${origin}${path}${query ? `?${query}` : ''}`);
    assert.ok(await page.evaluate(() => !!navigator.gpu), 'this Chrome has no WebGPU (navigator.gpu is missing)');
    const started = page.waitForFunction(
      (key) => window[key] || /Failed/.test(document.getElementById('status')?.textContent || ''),
      ready,
      { timeout: START_TIMEOUT },
    );
    await Promise.race([started, startFailed]);
    const status = await page.evaluate((key) => (window[key] ? null : document.getElementById('status').textContent), ready);
    assert.equal(status, null, `${path} failed to start: ${status}`);
  } catch (err) {
    await page.close();
    if (/Timeout/.test(err.message)) {
      throw new Error(`${path} never set window.${ready} within ${START_TIMEOUT / 1000} s. Problems so far: ${JSON.stringify([...new Set(problems)])}`);
    }
    throw err;
  }
  return { page, problems: () => [...new Set(problems)] };
}

/** Resolves in the page after `frames` animation frames. */
export const renderFrames = (page, frames) => page.evaluate(async (n) => {
  await new Promise((done) => { let i = 0; const tick = () => (++i < n ? requestAnimationFrame(tick) : done()); requestAnimationFrame(tick); });
}, frames);

/**
 * Luma (0–255) of each pixel of `rect` ([x0, y0, x1, y1] as fractions of the canvas, top-left origin),
 * downsampled to at most 96 pixels across, as a flat array in row order.
 */
export const readLuma = (page, rect = [0, 0, 1, 1]) => page.evaluate((r) => new Promise((done) => {
  // Registered after the page's animation loop, so this runs once the frame has been rendered
  // and before it is presented, while the WebGPU canvas can still be copied.
  requestAnimationFrame(() => {
    const source = window.__directedLighting?.renderer?.domElement || document.querySelector('canvas');
    const sx = r[0] * source.width;
    const sy = r[1] * source.height;
    const sw = (r[2] - r[0]) * source.width;
    const sh = (r[3] - r[1]) * source.height;
    const scale = Math.min(1, 96 / sw);
    const probe = document.createElement('canvas');
    probe.width = Math.max(1, Math.round(sw * scale));
    probe.height = Math.max(1, Math.round(sh * scale));
    const ctx = probe.getContext('2d');
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, probe.width, probe.height);
    const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
    const luma = [];
    for (let i = 0; i < data.length; i += 4) luma.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    done(luma);
  });
}), rect);

/** Mean luma (0–255) of `rect` ([x0, y0, x1, y1] as fractions of the canvas). */
export async function regionLuma(page, rect) {
  const luma = await readLuma(page, rect);
  return luma.reduce((a, b) => a + b, 0) / luma.length;
}

/** Mean luma (0–255) of the whole presented frame. */
export const meanLuma = (page) => regionLuma(page, [0, 0, 1, 1]);

/** Mean absolute per-pixel difference between two readLuma results of the same rect. */
export function meanAbsDiff(a, b) {
  assert.equal(a.length, b.length, 'meanAbsDiff needs two reads of the same rect');
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/** Linear-light value (0–1) of one display-encoded 0–255 luma value (sRGB decode). */
export function linearLuma(v255) {
  const c = v255 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Mean of the per-pixel linearised luma (0–1) of `rect` ([x0, y0, x1, y1] as fractions of the canvas). */
export async function regionLinearLuma(page, rect) {
  const luma = await readLuma(page, rect);
  return luma.reduce((a, v) => a + linearLuma(v), 0) / luma.length;
}
