// Measured render tests for The Room: the scene's lighting argument (contrast, the sky-light cut,
// lamplight at night, mullion shadows on Low), not only the absence of console errors.
//
// Run with `node --test tests/render/room.test.mjs`. Needs Google Chrome with WebGPU and the demo assets
// (`npm run assets`). Region rectangles are [x0, y0, x1, y1] fractions of the 960x600 canvas, measured on
// the camera named in each, and must sit wholly inside the named surface; re-measure them when the
// cameras or the layout in demo/scenes/theRoomLayout.js move.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopHarness, openPage, renderFrames, regionLinearLuma } from './harness.mjs';
import { ROOM_CAMERAS, SKY_CUT } from '../../demo/scenes/theRoomLayout.js';

const R = {
  // shaft, High: floorboards in full sun south of the bust's shadow (floor x 0.6..1.0, z -1.12..-0.95).
  sunPatch: [0.65, 0.79, 0.7, 0.81],
  // shaft, High: the west wall's interior face left of the window, in shadow.
  shadowWall: [0.01, 0.08, 0.11, 0.55],
  // Interior surfaces whose sky light the cut removes: the east wall on bounce; on threshold the door
  // opening, which shows the leaf and the room behind it.
  interior: { bounce: [0.03, 0.15, 0.2, 0.75], threshold: [0.47, 0.37, 0.6, 0.8] },
  // lamplight: the whole frame, the lit desk top (with what stands on it), and the window opening.
  frame: [0, 0, 1, 1],
  deskTop: [0.78, 0.47, 0.9, 0.488],
  window: [0.14, 0.02, 0.31, 0.4],
  // shaft, Low: a band across the floor patch, floor z -2.3 to -0.7 between x 0.9 and x 1.0, from the
  // shade north of the patch across the shadows of both upright bars and of the bust on its stand.
  patchLine: [[0.778, 0.684, 0.657, 0.857], [0.794, 0.691, 0.676, 0.87]],
};

// Thresholds the spec leaves open, each half the measured margin (headless Chrome, 2026-11-30).
// Cut off / cut on, interior region: measured 12.47 on bounce and 6.36 on threshold; half of the
// smaller margin over 1 is 2.68.
const SKY_CUT_MIN_RATIO = 3.68;
// Mean linear luma of the lamplight frame: measured 0.0197.
const LAMPLIGHT_FLOOR = 0.0098;

before(startHarness);
after(stopHarness);

/** Opens The Room with `query`, moves to camera `key` (and its hour) and settles 60 frames. */
async function view(key, query = 'quality=high') {
  const { page, problems } = await openPage('/', `scene=the-room&still=1&fsr=0&meter=0&${query}`);
  await page.evaluate((cam) => {
    const dl = window.__directedLighting;
    dl.camera.position.set(...cam.pos);
    dl.controls.target.set(...cam.target);
    dl.controls.update();
    if (cam.hour != null) dl.daylight.setHour(cam.hour);
  }, ROOM_CAMERAS[key]);
  await renderFrames(page, 60);
  return { page, problems };
}

/**
 * Display luma (0–255) at `n` steps along a band between two parallel segments `[x0, y0, x1, y1]`
 * (canvas fractions): each step is the mean of `across` points spread from the first segment to the
 * second, so texture grain running across the band averages out.
 */
const lumaAlong = (page, [a, b], n = 80, across = 7) => page.evaluate(({ a, b, n, across }) => new Promise((done) => {
  requestAnimationFrame(() => {
    const source = window.__directedLighting.renderer.domElement;
    const copy = document.createElement('canvas');
    copy.width = source.width;
    copy.height = source.height;
    const g = copy.getContext('2d');
    g.drawImage(source, 0, 0);
    const { data } = g.getImageData(0, 0, copy.width, copy.height);
    const at = (x, y) => {
      const i = (Math.round(y * (copy.height - 1)) * copy.width + Math.round(x * (copy.width - 1))) * 4;
      return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    };
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      let sum = 0;
      for (let j = 0; j < across; j++) {
        const u = j / (across - 1);
        const x0 = a[0] + (b[0] - a[0]) * u, y0 = a[1] + (b[1] - a[1]) * u;
        const x1 = a[2] + (b[2] - a[2]) * u, y1 = a[3] + (b[3] - a[3]) * u;
        sum += at(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      }
      out.push(sum / across);
    }
    done(out);
  });
}), { a, b, n, across });

for (const preset of ['low', 'medium', 'high', 'ultra']) {
  test(`the room renders at ${preset} with no errors and within the sampler budget`, async () => {
    const { page, problems } = await view('shaft', `quality=${preset}`);
    try {
      await page.waitForTimeout(500);
      assert.deepEqual(problems(), []);
      const report = await page.evaluate(() => window.__directedLighting.inspectMaterials());
      assert.equal(report.ok, true);
      // One sampler is kept for the probe grid, which inspectMaterials may not count yet.
      assert.ok(report.maxEstimated <= 15, `worst material binds ${report.maxEstimated} samplers`);
    } finally {
      await page.close();
    }
  });
}

test('contrast: the sun patch is at least 4x the shadowed wall (linear), on shaft at high', async () => {
  const { page } = await view('shaft');
  try {
    const patch = await regionLinearLuma(page, R.sunPatch);
    const wall = await regionLinearLuma(page, R.shadowWall);
    console.log(`# contrast: patch ${patch.toFixed(4)}, wall ${wall.toFixed(4)}, ratio ${(patch / wall).toFixed(2)}`);
    assert.ok(patch >= 4 * wall, `sun patch ${patch.toFixed(4)} is ${(patch / wall).toFixed(2)}x the shadowed wall ${wall.toFixed(4)}`);
  } finally {
    await page.close();
  }
});

for (const cam of ['bounce', 'threshold']) {
  test(`sky light does not leak: the cut darkens the interior on ${cam}`, async () => {
    const { page } = await view(cam);
    try {
      const on = await regionLinearLuma(page, R.interior[cam]);
      await page.evaluate(() => window.__directedLighting.sceneApi.setSkyCut(false));
      await renderFrames(page, 10);
      const off = await regionLinearLuma(page, R.interior[cam]);
      console.log(`# sky cut on ${cam}: on ${on.toFixed(4)}, off ${off.toFixed(4)}, ratio ${(off / on).toFixed(2)} (cut ${SKY_CUT})`);
      assert.ok(off > on * SKY_CUT_MIN_RATIO, `cut off ${off}, on ${on}`);
    } finally {
      await page.close();
    }
  });
}

test('day to night: lamplight is not black and the desk outshines the window', async () => {
  const { page } = await view('lamplight');
  try {
    const frame = await regionLinearLuma(page, R.frame);
    const desk = await regionLinearLuma(page, R.deskTop);
    const window = await regionLinearLuma(page, R.window);
    console.log(`# lamplight: frame ${frame.toFixed(4)}, desk ${desk.toFixed(4)}, window ${window.toFixed(4)}`);
    assert.ok(frame > LAMPLIGHT_FLOOR, `lamplight frame mean ${frame}`);
    assert.ok(desk > window, `desk ${desk} is not brighter than the window ${window}`);
  } finally {
    await page.close();
  }
});

test('mullions on low: luminance across the sun patch alternates lit and shadowed', async () => {
  const { page } = await view('shaft', 'quality=low');
  try {
    const luma = await lumaAlong(page, R.patchLine);
    const lo = Math.min(...luma), hi = Math.max(...luma);
    const mid = (lo + hi) / 2, band = (hi - lo) * 0.1;
    // Count crossings of the midpoint, with a small hysteresis band so texture grain is not counted.
    let state = null, transitions = 0;
    for (const v of luma) {
      const next = v > mid + band ? 'lit' : v < mid - band ? 'shadow' : state;
      if (state && next !== state) transitions++;
      state = next;
    }
    console.log(`# mullions: ${transitions} transitions, luma ${lo.toFixed(0)}..${hi.toFixed(0)}: ${luma.map((v) => v.toFixed(0)).join(' ')}`);
    assert.ok(transitions >= 4, `only ${transitions} lit/shadow transitions`);
  } finally {
    await page.close();
  }
});

test('a missing asset fails loudly with the fix', async () => {
  await assert.rejects(
    openPage('/', 'scene=the-room', { beforeLoad: (page) => page.route('**/assets/models/**', (r) => r.abort()) }),
    /Missing demo asset .*npm run assets/,
  );
});
