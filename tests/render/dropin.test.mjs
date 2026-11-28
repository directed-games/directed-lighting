// Drop-in render test: a plain game-like scene (demo/dropin.js, built only through the package's public
// exports) with the kit added the way a game would add it. Covers the four failures the unit tests
// could not see: a black sky with a normal camera far plane, the game's own point light doing nothing,
// a moving crate's shadow frozen in place, and a mesh added after setup not reflecting the sky.
//
// Run with `npm run test:render`. Needs Google Chrome with WebGPU; set SMOKE_HEADED=1 to watch it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT, startHarness, stopHarness, harnessOrigin, openPage, renderFrames, readLuma, regionLuma, meanAbsDiff } from './harness.mjs';

const FRAMES = 30;

// Screen regions as [x0, y0, x1, y1] fractions of the 960x600 canvas (top-left origin). Measured once
// from screenshots of /dropin.html at that size (camera at (7, 4, 9) looking at (0, 1, 0), default sun):
// SKY is the top strip; LAMP is the ground pool the point light throws around the crate; CRATE_SHADOW
// sits inside the crate's shadow to its right (pixels 490-533 x 360-375), clear of the crate itself;
// METAL_BOX sits inside the box addMetalBox() adds (its top and left faces, pixels 480-557 x 318-432).
const SKY = [0, 0, 1, 0.15];
const LAMP = [0.3, 0.45, 0.6, 0.8];
const CRATE_SHADOW = [0.51, 0.6, 0.555, 0.625];
const METAL_BOX = [0.5, 0.53, 0.58, 0.72];
// Centre-top of the frame, sky only, where the far side of a dome left at the origin is clipped once the
// camera is 300 units out (far = 1000): measured 4.6 with the dome at the origin, 206 centred on the camera.
const FAR_SKY = [0.35, 0.05, 0.65, 0.25];

// Frame-to-frame noise on this page: about 0.55 mean absolute luma over the whole frame, and under 0.15
// in each region's mean. Measured values: sky 183.6, lamp on/off difference 49, shadow region 210 -> 223.7
// when the crate moves, metal box 181.7, setEnabled(false) difference 125, return after true 0.58.
const SKY_MIN = 60;
const LAMP_MIN_DIFF = 3;
const SHADOW_MIN_RISE = 5;
// Metal box controls (same region): no box 221.0, box with the sky environment 181.7, box with
// scene.environment = null 16.1, matte black box with the environment 40.9. The floor sits between the
// matte-black control and the reflective box; the drop catches a box that is bright for other reasons.
const METAL_MIN = 100;
const METAL_MIN_DROP = 80;
const TOGGLE_MIN_DIFF = 20;
// The kit frame after a round trip may differ by frame noise only (0.55), not by a stuck setting.
const TOGGLE_MAX_RETURN = 2;

before(startHarness);
after(stopHarness);

/** Opens the drop-in page with `query` and renders FRAMES frames. */
async function openDropIn(query = '') {
  const opened = await openPage('/dropin.html', query, { ready: '__dropin' });
  await renderFrames(opened.page, FRAMES);
  return opened;
}

/** Problems after letting asynchronous WebGPU validation errors arrive. */
async function settledProblems({ page, problems }) {
  await page.waitForTimeout(500);
  return problems();
}

test('sky is visible with camera.far = 1000', async () => {
  const opened = await openDropIn('far=1000');
  try {
    const sky = await regionLuma(opened.page, SKY);
    assert.ok(sky > SKY_MIN, `top of the frame has mean luma ${sky.toFixed(1)} (want > ${SKY_MIN}); the sky dome is outside the far plane?`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await opened.page.close();
  }
});

test('the sky stays visible with the camera 300 units from the origin', async () => {
  const opened = await openDropIn('far=1000');
  const { page } = opened;
  try {
    // Straight back along the view direction (7, 0, 9), so the far side of a dome left at the origin is
    // about 900 + 300 units ahead: past far = 1000, which would render that part of the sky black.
    await page.evaluate(() => window.__dropin.moveCamera(7 * 300 / Math.hypot(7, 9), 0, 9 * 300 / Math.hypot(7, 9)));
    await renderFrames(page, FRAMES);
    const sky = await regionLuma(page, FAR_SKY);
    assert.ok(sky > SKY_MIN, `with the camera 300 units out the centre-top of the frame has mean luma ${sky.toFixed(1)} (want > ${SKY_MIN}); the sky dome is not centred on the camera?`);
    const report = await page.evaluate(() => window.__directedLighting.check());
    assert.equal(report.items.find((i) => i.id === 'sky-radius').status, 'pass');
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await page.close();
  }
});

test('the game point light visibly lights the scene', async () => {
  const opened = await openDropIn();
  const { page } = opened;
  try {
    const lit = await readLuma(page, LAMP);
    await page.evaluate(() => window.__dropin.setLamp(false));
    await renderFrames(page, FRAMES);
    const dark = await readLuma(page, LAMP);
    const diff = meanAbsDiff(lit, dark);
    assert.ok(diff > LAMP_MIN_DIFF, `turning the point light off changed the lamp region by ${diff.toFixed(2)} luma (want > ${LAMP_MIN_DIFF})`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await page.close();
  }
});

test('the crate shadow follows the crate', async () => {
  const opened = await openDropIn();
  const { page } = opened;
  try {
    const before = await regionLuma(page, CRATE_SHADOW);
    await page.evaluate(() => window.__dropin.moveCrate(3));
    await renderFrames(page, FRAMES);
    const after = await regionLuma(page, CRATE_SHADOW);
    assert.ok(after - before > SHADOW_MIN_RISE, `the crate's old shadow region went from ${before.toFixed(1)} to ${after.toFixed(1)} luma after the crate moved (want a rise > ${SHADOW_MIN_RISE}); the shadow stayed behind?`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await page.close();
  }
});

test('a mesh added after setup reflects the sky', async () => {
  const opened = await openDropIn();
  const { page } = opened;
  try {
    await page.evaluate(() => window.__dropin.addMetalBox());
    await renderFrames(page, FRAMES);
    const box = await regionLuma(page, METAL_BOX);
    assert.ok(box > METAL_MIN, `the metal box added after setup has mean luma ${box.toFixed(1)} (want > ${METAL_MIN}); scene.environment is not set?`);
    // Control: without the environment the same box must go dark, so its brightness is the sky's reflection.
    await page.evaluate(() => {
      const { scene } = window.__dropin.rig;
      window.__savedEnvironment = scene.environment;
      scene.environment = null;
    });
    await renderFrames(page, FRAMES);
    const unlit = await regionLuma(page, METAL_BOX);
    await page.evaluate(() => { window.__dropin.rig.scene.environment = window.__savedEnvironment; });
    await renderFrames(page, FRAMES);
    assert.ok(box - unlit > METAL_MIN_DROP, `clearing scene.environment only dropped the metal box from ${box.toFixed(1)} to ${unlit.toFixed(1)} luma (want a drop > ${METAL_MIN_DROP}); the box is not lit by the sky reflection`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await page.close();
  }
});

test('rig.check() passes and the check command exits 0', async () => {
  const opened = await openDropIn();
  try {
    const report = await opened.page.evaluate(() => window.__directedLighting.check());
    const failing = report.items.filter((i) => i.status === 'fail');
    assert.equal(report.ok, true, `rig.check() failed: ${JSON.stringify(failing, null, 2)}`);
  } finally {
    await opened.page.close();
  }
  const result = await runCheckCommand(`${harnessOrigin()}/dropin.html?far=1000`);
  assert.equal(result.code, 0, `directed-lighting check ${result.outcome}.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
});

/** Runs `directed-lighting check` against `url` and resolves with its exit code and output. */
async function runCheckCommand(url, extraArgs = []) {
  const outDir = mkdtempSync(join(tmpdir(), 'dropin-check-'));
  const result = await new Promise((done) => {
    execFile(process.execPath, [resolve(ROOT, 'bin/directed-lighting.mjs'), 'check', '--url', url, '--out', outDir, ...extraArgs], { cwd: ROOT, timeout: 120_000 }, (error, stdout, stderr) => {
      const code = error ? (error.code ?? error.signal) : 0;
      done({ code, outcome: error && error.killed ? 'timed out after 120 s' : `exited ${code}`, stdout, stderr });
    });
  });
  rmSync(outDir, { recursive: true, force: true });
  return result;
}

test("the game's own WebGPURenderer with INTEGRATION.md's settings passes rig.check() and renders cleanly", async () => {
  const opened = await openDropIn('renderer=plain&far=1000');
  try {
    const report = await opened.page.evaluate(() => window.__directedLighting.check());
    const failing = report.items.filter((i) => i.status === 'fail');
    assert.equal(report.ok, true, `rig.check() failed: ${JSON.stringify(failing, null, 2)}`);
    assert.equal(report.items.find((i) => i.id === 'renderer').status, 'pass');
    const sky = await regionLuma(opened.page, SKY);
    assert.ok(sky > SKY_MIN, `with the plain renderer the top of the frame has mean luma ${sky.toFixed(1)} (want > ${SKY_MIN})`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await opened.page.close();
  }
});

test('a bare WebGPURenderer without shadow maps fails the renderer check with the fix', async () => {
  const opened = await openDropIn('renderer=bare');
  try {
    const item = await opened.page.evaluate(() => window.__directedLighting.check().items.find((i) => i.id === 'renderer'));
    assert.equal(item.status, 'fail', JSON.stringify(item));
    assert.match(item.fix, /renderer\.shadowMap\.enabled = true/);
  } finally {
    await opened.page.close();
  }
});

test('the check command fails on a WebGPU/lighting console error, naming it', async () => {
  const result = await runCheckCommand(`${harnessOrigin()}/dropin.html?far=1000&console-error=1`);
  assert.equal(result.code, 1, `directed-lighting check ${result.outcome} (want 1).\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /a console error logged on purpose/);
});

test('the check command ignores unrelated console errors unless --strict-console is passed', async () => {
  const url = `${harnessOrigin()}/dropin.html?far=1000&other-console-error=1`;
  const relaxed = await runCheckCommand(url);
  assert.equal(relaxed.code, 0, `directed-lighting check ${relaxed.outcome} (want 0).\nstdout:\n${relaxed.stdout}\nstderr:\n${relaxed.stderr}`);
  assert.match(relaxed.stdout, /WARN console:.*analytics: failed to send telemetry/);
  const strict = await runCheckCommand(url, ['--strict-console']);
  assert.equal(strict.code, 1, `directed-lighting check --strict-console ${strict.outcome} (want 1).\nstdout:\n${strict.stdout}\nstderr:\n${strict.stderr}`);
});

test('setEnabled toggles after the first render and comes back to the kit frame', async () => {
  const opened = await openDropIn();
  const { page } = opened;
  try {
    const kit = await readLuma(page);
    await page.evaluate(() => window.__directedLighting.setEnabled(false));
    await renderFrames(page, FRAMES);
    const game = await readLuma(page);
    await page.evaluate(() => window.__directedLighting.setEnabled(true));
    await renderFrames(page, FRAMES);
    const back = await readLuma(page);
    const offDiff = meanAbsDiff(kit, game);
    const backDiff = meanAbsDiff(kit, back);
    assert.ok(offDiff > TOGGLE_MIN_DIFF, `setEnabled(false) changed the frame by only ${offDiff.toFixed(2)} luma (want > ${TOGGLE_MIN_DIFF})`);
    assert.ok(backDiff < TOGGLE_MAX_RETURN, `after setEnabled(true) the frame is ${backDiff.toFixed(2)} luma from the first kit frame (want < ${TOGGLE_MAX_RETURN})`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await page.close();
  }
});

test('adopting the game point light after rendering has started', async () => {
  const opened = await openDropIn();
  const { page } = opened;
  try {
    const result = await page.evaluate(() => window.__directedLighting.adoptLights([window.__dropin.lamp]).skipped.map((s) => s.reason));
    await renderFrames(page, FRAMES);
    assert.equal(await page.evaluate(() => window.__directedLighting.isAdopted(window.__dropin.lamp)), true, `the lamp was not adopted (skipped: ${JSON.stringify(result)})`);
    const lit = await readLuma(page, LAMP);
    await page.evaluate(() => window.__dropin.setLamp(false));
    await renderFrames(page, FRAMES);
    const dark = await readLuma(page, LAMP);
    const diff = meanAbsDiff(lit, dark);
    assert.ok(diff > LAMP_MIN_DIFF, `turning the adopted point light off changed the lamp region by ${diff.toFixed(2)} luma (want > ${LAMP_MIN_DIFF})`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await page.close();
  }
});

test("post: 'node' renders through the game's own RenderPipeline", async () => {
  const opened = await openDropIn('post=node&far=1000');
  try {
    const sky = await regionLuma(opened.page, SKY);
    assert.ok(sky > SKY_MIN, `with post: 'node' the top of the frame has mean luma ${sky.toFixed(1)} (want > ${SKY_MIN})`);
    assert.deepEqual(await settledProblems(opened), []);
  } finally {
    await opened.page.close();
  }
});
