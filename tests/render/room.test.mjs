// Measured render tests for The Room: errors and the sampler budget on Low and Ultra, the window
// contrast, the sky-light cut, bounce from the probe grid, exposure adaptation, re-bake hitching and a
// missing asset. Thresholds are fixed round numbers; each test notes the value measured on 2026-11-30.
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
  // shaft, High: floorboards in full sun between two mullion shadows, in the patch's near row.
  sunPatch: [0.61, 0.78, 0.67, 0.8],
  // shaft, High: the west wall's interior face below the window, in shadow, clear of the sill (above,
  // ends about y 0.5) and the skirting (below, from about y 0.67 at this x).
  shadowWall: [0.01, 0.53, 0.15, 0.58],
  // bounce, High: the east wall in shadow, left of the picture (the sky cut and the bounce tests).
  shadowWallFromBounce: [0.03, 0.15, 0.2, 0.75],
};

const SKY_CUT_MIN_RATIO = 1.5;
const BOUNCE_MIN_RATIO = 1.2;
// Three 60 Hz frames. Before the reflection capture had its own render context, two frames per re-bake
// took about 117 ms (every material rebuilt).
const REBAKE_FRAME_LIMIT_MS = 50;

before(startHarness);
after(stopHarness);

/**
 * Opens The Room with `query`, moves to camera `key` of ROOM_CAMERAS (or a camera object) and its hour,
 * and settles 60 frames.
 */
async function view(key, query = 'quality=high') {
  const { page, problems } = await openPage('/', `scene=the-room&still=1&fsr=0&meter=0&${query}`);
  await page.evaluate((cam) => {
    const dl = window.__directedLighting;
    if (cam.free) dl.controls.maxPolarAngle = Math.PI;
    dl.camera.position.set(...cam.pos);
    dl.controls.target.set(...cam.target);
    dl.controls.update();
    if (cam.hour != null) dl.daylight.setHour(cam.hour);
  }, typeof key === 'string' ? ROOM_CAMERAS[key] : key);
  await renderFrames(page, 60);
  return { page, problems };
}

for (const preset of ['low', 'ultra']) {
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
  // The spec's fixed 4x; measured 7.44.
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

test('sky light does not leak: the cut darkens the interior on bounce', async () => {
  // Cut off / cut on, shadowed east wall: measured 10.66.
  const { page } = await view('bounce');
  try {
    const on = await regionLinearLuma(page, R.shadowWallFromBounce);
    await page.evaluate(() => window.__directedLighting.sceneApi.setSkyCut(false));
    await renderFrames(page, 10);
    const off = await regionLinearLuma(page, R.shadowWallFromBounce);
    console.log(`# sky cut on bounce: on ${on.toFixed(4)}, off ${off.toFixed(4)}, ratio ${(off / on).toFixed(2)} (cut ${SKY_CUT})`);
    assert.ok(off > on * SKY_CUT_MIN_RATIO, `cut off ${off}, on ${on}`);
  } finally {
    await page.close();
  }
});

test('bounce: the shadowed wall is brighter with the probe grid than without, on bounce at high', async () => {
  // With / without the grid at 16:30: measured 1.71.
  const lumaOf = async (query) => {
    const { page, problems } = await view('bounce', query);
    try {
      assert.deepEqual(problems(), []);
      return await regionLinearLuma(page, R.shadowWallFromBounce);
    } finally {
      await page.close();
    }
  };
  const withBounce = await lumaOf('quality=high');
  const withoutBounce = await lumaOf('quality=high&bounce=0');
  console.log(`# bounce: with ${withBounce.toFixed(4)}, without ${withoutBounce.toFixed(4)}, ratio ${(withBounce / withoutBounce).toFixed(2)}`);
  assert.ok(withBounce > withoutBounce * BOUNCE_MIN_RATIO, `with ${withBounce}, without ${withoutBounce}`);
});

test('re-baking does not hitch', async () => {
  // Worst frame during the re-bake: measured 16.8 ms (a steady 60 Hz frame).
  const { page, problems } = await view('shaft');
  try {
    const { steady, rebake, bakes } = await page.evaluate(() => new Promise((done) => {
      const dl = window.__directedLighting;
      const intervals = [];
      let last = performance.now();
      let phase = 'steady';
      const steadyIntervals = [];
      let n = 0, after = 0;
      const tick = (now) => {
        (phase === 'steady' ? steadyIntervals : intervals).push(now - last);
        last = now;
        n++;
        if (phase === 'steady' && n === 30) { phase = 'rebake'; dl.daylight.setHour(21.5); }
        if (phase === 'rebake' && dl.bounce.bakes >= 2 && !dl.bounce.baking && ++after > 10) {
          done({ steady: Math.max(...steadyIntervals), rebake: intervals, bakes: dl.bounce.bakes });
          return;
        }
        if (n > 900) { done({ steady: Math.max(...steadyIntervals), rebake: intervals, bakes: dl.bounce.bakes }); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }));
    const worst = Math.max(...rebake);
    console.log(`# re-bake: ${bakes} bakes, worst frame ${worst.toFixed(1)} ms over ${rebake.length} frames (steady worst ${steady.toFixed(1)} ms): ${rebake.map((v) => v.toFixed(0)).join(' ')}`);
    assert.equal(bakes, 2);
    assert.deepEqual(problems(), []);
    assert.ok(worst < REBAKE_FRAME_LIMIT_MS, `a frame took ${worst.toFixed(1)} ms during the re-bake`);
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

test('exposure adapts: darker outside, brighter inside', async () => {
  // Measured gains: threshold 0.61, bounce 3.0 (the cap).
  // No `still=1` and no `meter=0`: the GPU meter runs on real frame time and each camera button is a cut.
  const { page, problems } = await openPage('/', 'scene=the-room&quality=high&fsr=0');
  try {
    const gainAt = async (label) => {
      await page.getByRole('button', { name: label, exact: true }).click();
      await renderFrames(page, 90);
      return page.evaluate(() => window.__directedLighting.post.exposureMeter.readbackAsync());
    };
    const threshold = await gainAt('Threshold');
    const bounce = await gainAt('Bounce');
    console.log(`# meter gain: threshold ${threshold.gain.toFixed(3)} (target ${threshold.targetGain.toFixed(3)}), bounce ${bounce.gain.toFixed(3)} (target ${bounce.targetGain.toFixed(3)})`);
    assert.ok(threshold.frame > 10, 'the GPU meter did not run');
    assert.ok(threshold.gain < bounce.gain, `threshold ${threshold.gain}, bounce ${bounce.gain}`);
    assert.ok(threshold.gain >= 0.34 && bounce.gain <= 3.01, `gains left [0.35, 3.0]: ${threshold.gain}, ${bounce.gain}`);
    assert.deepEqual(problems(), []);
  } finally {
    await page.close();
  }
});
