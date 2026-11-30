// Measured render tests for The Room: the scene's lighting argument (contrast, the sky-light cut,
// lamplight at night, mullion shadows on Low, bounce that follows the hour), not only the absence of
// console errors.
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
  // Interior surfaces whose sky light the cut removes: the east wall on bounce; on threshold the door
  // opening, which shows the room behind it (the bust, the shelves, the floor).
  interior: { bounce: [0.03, 0.15, 0.2, 0.75], threshold: [0.35, 0.2, 0.5, 0.85] },
  // lamplight: the whole frame, the lit desk top (with what stands on it), and the window opening.
  frame: [0, 0, 1, 1],
  deskTop: [0.74, 0.44, 0.86, 0.47],
  window: [0, 0, 0.2, 0.22],
  // bounce, High: the east wall in shadow, left of the picture.
  shadowWallFromBounce: [0.03, 0.15, 0.2, 0.75],
  // CEILING_VIEW: the ceiling over the afternoon sun patch (x 0.6..1.0, z -1.25..-1.6) and over the desk
  // lamp (x 0.6..1.0, z -2.73..-3.09). The view looks almost straight up from between them and the two
  // regions sit symmetrically about the frame's centre, so the vignette weighs them alike.
  ceilingOverPatch: [0.35, 0.18, 0.55, 0.3],
  ceilingOverLamp: [0.35, 0.7, 0.55, 0.82],
  // lamplight: bare north wall below the wall clock (which ends about y 0.14) and above the desk lamp's
  // head (from about y 0.27) and the pan's handle, to the right of the bookshelf, outside the desk lamp's
  // cone and at the edge of the oil lamp's 2.2 m reach, so only bounce lights it.
  nightWall: [0.77, 0.17, 0.82, 0.25],
};

// Test-only view for the mullion check: square on to the east wall, where the sun patch climbs it. From
// `shaft` every line across the floor patch also crosses the bust's shadow, which would pass the test with
// no bars at all. On the wall at y 0.44..0.52, z -2.4..-1.35, the band lies wholly inside the lit patch,
// clear of the bust's shadow (below y 0.33) and of the top horizontal bar's (about y 0.72), so its only
// dark runs are the shadows of the two upright bars (about z -2.10 and -1.67).
const WALL_VIEW = { pos: [0.4, 0.8, -1.85], target: [2.5, 0.6, -1.85] };
const PATCH_BAND = { from: [2.49, 0.44, -2.4], to: [2.49, 0.44, -1.35], across: [0, 0.08, 0] };

// Test-only view for the ceiling, which no room camera shows: from low between the patch and the desk,
// looking almost straight up (south at the top of the frame). `free` lifts OrbitControls' polar clamp,
// which would otherwise swing a camera looking up to above the ceiling.
const CEILING_VIEW = { pos: [1.0, 0.3, -2.0], target: [1.0, 3.4, -2.15], free: true };

// Thresholds the spec leaves open, each half the measured margin over its pass point (headless Chrome,
// 2026-11-30, probe grid baked, sky cut 0.12, sky environment re-captured at the scene's hour before the
// first bake, `threshold` close on the door, brass pan on the desk). The spec's fixed 4x contrast
// measured 7.40.
// Cut off / cut on, interior region: measured 10.56 on bounce and 3.37 on threshold (the dust shaft's
// haze in the doorway is not cut); half of the smaller margin over 1 is 1.18, so 1 + 1.18.
const SKY_CUT_MIN_RATIO = 2.18;
// Mean linear luma of the lamplight frame: measured 0.0110; half of it.
const LAMPLIGHT_FLOOR = 0.0055;
// With / without the probe grid: shadowed east wall on bounce at 16:30 measured 1.73; bare north wall below
// the clock at night on lamplight measured 1.67. Half of each margin over 1.
const BOUNCE_MIN_RATIO = 1.36;
const NIGHT_BOUNCE_MIN_RATIO = 1.33;
// After the re-bake at 21:30, ceiling over the desk lamp / ceiling over the afternoon patch: measured
// 1.34 (0.0051 / 0.0038); half the margin over 1.
const CEILING_MIN_RATIO = 1.17;
// Longest frame while the grid re-bakes and the reflection probe re-captures. Measured 16.8 ms, the same
// as a steady frame at 60 Hz; before the capture had its own render context, two frames per re-bake
// took about 117 ms (every material rebuilt). Three 60 Hz frames (a fixed limit, not a margin).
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

/** Waits (up to `limit` frames) until the bounce has re-baked `bakes` times in all and is not baking. */
async function settleBounce(page, bakes = 2, limit = 600) {
  for (let frames = 0; frames < limit; frames += 10) {
    const s = await page.evaluate(() => { const b = window.__directedLighting.bounce; return { bakes: b.bakes, baking: b.baking }; });
    if (s.bakes >= bakes && !s.baking) return;
    await renderFrames(page, 10);
  }
  assert.fail(`bounce did not finish ${bakes} bakes within ${limit} frames`);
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
  const { page } = await view(WALL_VIEW, 'quality=low');
  try {
    // Project the band's world-space edges to canvas fractions with the page's camera.
    const band = await page.evaluate(({ from, to, across }) => {
      const { camera } = window.__directedLighting;
      const V = camera.position.constructor;
      const at = (p) => { const v = new V(...p).project(camera); return [(v.x + 1) / 2, (1 - v.y) / 2]; };
      const edge = (offset) => [...at(from.map((v, i) => v + offset[i])), ...at(to.map((v, i) => v + offset[i]))];
      return [edge([0, 0, 0]), edge(across)];
    }, PATCH_BAND);
    const luma = await lumaAlong(page, band);
    const lo = Math.min(...luma), hi = Math.max(...luma);
    // Thresholds relative to the band's median (lit plaster): a sample is lit above 85% of it and in
    // shadow below 60%. A min-max midpoint would adapt to plaster grain and count it when the bars are
    // gone (measured without bars: 159..180, 6 midpoint crossings); bar shadows dip to about 40..60.
    const median = [...luma].sort((a, b) => a - b)[Math.floor(luma.length / 2)];
    let state = null, transitions = 0;
    for (const v of luma) {
      const next = v > median * 0.85 ? 'lit' : v < median * 0.6 ? 'shadow' : state;
      if (state && next !== state) transitions++;
      state = next;
    }
    console.log(`# mullions: ${transitions} transitions, median ${median.toFixed(0)}, luma ${lo.toFixed(0)}..${hi.toFixed(0)}: ${luma.map((v) => v.toFixed(0)).join(' ')}`);
    // Both ends are lit, so each bar shadow is two transitions: two bars, at least four.
    assert.ok(transitions >= 4, `only ${transitions} lit/shadow transitions`);
  } finally {
    await page.close();
  }
});

test('bounce: the shadowed wall is brighter with the probe grid than without, on bounce at high', async () => {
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

test('bounce follows the hour', async () => {
  const { page, problems } = await view(CEILING_VIEW);
  const read = async () => [await regionLinearLuma(page, R.ceilingOverPatch), await regionLinearLuma(page, R.ceilingOverLamp)];
  try {
    // Guard: with re-baking held off, the afternoon grid at 21:30 still lights the ceiling over the patch
    // more than over the desk, so these regions tell a stale grid from a re-baked one.
    await page.evaluate(() => {
      const { bounce, daylight } = window.__directedLighting;
      bounce.held = bounce.update;
      bounce.update = () => {};
      daylight.setHour(21.5);
    });
    await renderFrames(page, 30);
    const [stalePatch, staleLamp] = await read();
    await page.evaluate(() => { const { bounce } = window.__directedLighting; bounce.update = bounce.held; });
    await settleBounce(page);
    await renderFrames(page, 30);
    const [patch, lamp] = await read();
    console.log(`# ceiling at 21:30 over patch / over desk: stale grid ${stalePatch.toFixed(4)} / ${staleLamp.toFixed(4)}, re-baked ${patch.toFixed(4)} / ${lamp.toFixed(4)}`);
    assert.deepEqual(problems(), []);
    assert.ok(stalePatch > staleLamp, `guard: a stale grid ${stalePatch} / ${staleLamp} does not light the patch more`);
    assert.ok(lamp > patch * CEILING_MIN_RATIO, `ceiling over the lamp ${lamp} is not ${CEILING_MIN_RATIO}x the ceiling over the patch ${patch}`);
  } finally {
    await page.close();
  }
});

test('lamp bounce is present at night', async () => {
  const lumaOf = async (query, bounce) => {
    const { page } = await view('lamplight', query);
    try {
      if (bounce) await settleBounce(page);
      await renderFrames(page, 30);
      return await regionLinearLuma(page, R.nightWall);
    } finally {
      await page.close();
    }
  };
  const withBounce = await lumaOf('quality=high', true);
  const withoutBounce = await lumaOf('quality=high&bounce=0', false);
  console.log(`# night bounce: with ${withBounce.toFixed(4)}, without ${withoutBounce.toFixed(4)}, ratio ${(withBounce / withoutBounce).toFixed(2)}`);
  assert.ok(withBounce > withoutBounce * NIGHT_BOUNCE_MIN_RATIO, `with ${withBounce}, without ${withoutBounce}`);
});

test('re-baking does not hitch', async () => {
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
