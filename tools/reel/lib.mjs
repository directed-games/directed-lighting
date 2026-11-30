// Deterministic frame capture for the sizzle reel.
//
// The demo runs on a virtual clock injected before any page script: performance.now, Date.now and
// requestAnimationFrame are replaced, Math.random is seeded. Each `tick(ms)` advances the clock and runs
// one animation frame, so two page loads with different graphics settings render identical frames at the
// same tick — which is what lets a wipe compare "Off" and "On" pixel for pixel.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// REEL_W / REEL_H shrink the plates for quick motion previews; the compositor expects 1920x1080.
export const W = Number(process.env.REEL_W) || 1920;
export const H = Number(process.env.REEL_H) || 1080;

const VIRTUAL_TIME = `(() => {
  let now = 0, id = 0;
  const cbs = new Map();
  const epoch = 1764460800000;
  performance.now = () => now;
  Date.now = () => epoch + now;
  window.requestAnimationFrame = (cb) => { const i = ++id; cbs.set(i, cb); return i; };
  window.cancelAnimationFrame = (i) => { cbs.delete(i); };
  let s = 0x2f6e2b1;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  window.__vt = {
    get now() { return now; },
    tick(ms) {
      now += ms;
      const list = [...cbs.values()];
      cbs.clear();
      for (const cb of list) cb(now);
    },
  };
})();`;

// Hide every piece of demo UI; only the WebGPU canvas is captured.
const CLEAN_CSS = `
  body > *:not(#viewport):not(canvas) { display: none !important; }
  #viewport, body > canvas { position: fixed !important; inset: 0 !important; }
  canvas { cursor: none !important; }
`;

let server = null;
let browser = null;
let origin = null;

export async function start({ headed = !!process.env.REEL_HEADED } = {}) {
  // A private server with no file watcher: a capture page must never hot-reload (an edit to the demo
  // while plates render would restart the page mid-shot). REEL_ORIGIN points at another server instead.
  if (process.env.REEL_ORIGIN) {
    origin = process.env.REEL_ORIGIN.replace(/\/$/, '');
  } else {
    server = await createServer({
      root: resolve(ROOT, 'demo'),
      configFile: resolve(ROOT, 'vite.config.js'),
      logLevel: 'silent',
      // Its own dependency cache, so it never re-optimizes the cache a running `npm run dev` is using.
      cacheDir: resolve(ROOT, '.cache/reel/vite'),
      server: { host: '127.0.0.1', hmr: false, watch: null },
    });
    await server.listen();
    origin = server.resolvedUrls.local[0].replace(/\/$/, '');
  }
  browser = await chromium.launch({
    channel: 'chrome',
    headless: !headed,
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
  });
  return { origin, browser };
}

export async function stop() {
  if (browser) await browser.close();
  if (server) await server.close();
  browser = server = null;
}

/**
 * Opens a demo page on the virtual clock at 1920x1080 and waits for `window[ready]`.
 * Returns a handle with `tick`, `run` (evaluate in page), and `grab` (JPEG of the canvas).
 */
export async function openShot(path, query, { ready = '__directedLighting', width = W, height = H, log = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => {
    if (log) console.log('  [page]', m.type(), m.text().slice(0, 200));
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => errors.push(`uncaught: ${e.message}`));
  await page.addInitScript(VIRTUAL_TIME);
  const qs = new URLSearchParams(query).toString();
  await page.goto(`${origin}${path}${qs ? `?${qs}` : ''}`);
  await page.addStyleTag({ content: CLEAN_CSS });
  // Startup may wait on an animation frame before the API is published (The Room yields one before its
  // bounce bake). Nothing else ticks the virtual clock during load, so pump it without advancing time.
  await page.waitForFunction((k) => {
    if (window[k] || /Failed/.test(document.getElementById('status')?.textContent || '')) return true;
    window.__vt.tick(0);
    return false;
  }, ready, { timeout: 90_000, polling: 250 });
  const failed = await page.evaluate(() => document.getElementById('status')?.textContent || '');
  if (/Failed/.test(failed)) throw new Error(`${path}: ${failed}`);

  const handle = {
    page,
    errors,
    /** Advances the virtual clock by `ms` and renders one frame; waits for the GPU queue. */
    async tick(ms = 1000 / 30) {
      await page.evaluate(async ([ms, key]) => {
        window.__vt.tick(ms);
        const r = window[key]?.renderer;
        const device = r?.backend?.device;
        if (device) await device.queue.onSubmittedWorkDone();
      }, [ms, ready]);
    },
    /** Runs `fn(api, arg)` in the page, where `api` is window[ready]. */
    run(fn, arg) {
      return page.evaluate(([src, a, key]) => {
        // eslint-disable-next-line no-new-func
        const f = new Function(`return (${src})`)();
        return f(window[key], a);
      }, [fn.toString(), arg ?? null, ready]);
    },
    async grab(file) {
      await mkdir(dirname(file), { recursive: true });
      await page.screenshot({ path: file, type: 'jpeg', quality: 94, clip: { x: 0, y: 0, width, height } });
    },
    close: () => page.close(),
  };
  return handle;
}
