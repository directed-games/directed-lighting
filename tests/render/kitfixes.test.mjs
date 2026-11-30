// Measured render tests for the kit fixes: each one reads the presented frame back and asserts on a
// brightness or difference number, not only on the absence of console errors.
//
// Run with `node --test tests/render/kitfixes.test.mjs`. Needs Google Chrome with WebGPU.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopHarness, openPage, renderFrames, readLuma } from './harness.mjs';

before(startHarness);
after(stopHarness);

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const mad = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

/** Opens the demo, settles 60 frames, returns the page, its luma array and its problem list. */
async function shoot(query) {
  const { page, problems } = await openPage('/', `${query}&still=1&fsr=0`);
  await renderFrames(page, 60);
  return { page, problems, luma: await readLuma(page) };
}

test('raymarched god rays render without error and are not black', async () => {
  const q = 'scene=the-room&quality=high&meter=0';
  const screen = await shoot(`${q}&g.godrays=screen-space-shafts`);
  const shadow = await shoot(`${q}&g.godrays=shadow-map-raymarched`);
  try {
    await shadow.page.waitForTimeout(500);
    assert.deepEqual(shadow.problems(), []);
    const raymarched = await shadow.page.evaluate(() => !!window.__directedLighting.post.godrays.godraysNode);
    assert.equal(raymarched, true, 'the shadow-map branch was not taken');
    const ratio = mean(shadow.luma) / mean(screen.luma);
    assert.ok(ratio > 0.5 && ratio < 1.5, `raymarched frame is ${ratio}x the screen-space frame`);
  } finally { await screen.page.close(); await shadow.page.close(); }
});

test('raymarched god rays fall back to screen-space shafts under a cascaded sun', async () => {
  const s = await shoot('scene=the-room&quality=high&meter=0&g.cascades=two-cascades&g.godrays=shadow-map-raymarched');
  try {
    assert.deepEqual(s.problems(), []);
    assert.equal(await s.page.evaluate(() => !!window.__directedLighting.post.godrays.godraysNode), false);
  } finally { await s.page.close(); }
});

test('ray tracing changes the frame on the High preset', async () => {
  const off = await shoot('scene=gallery&quality=high');
  await renderFrames(off.page, 10);
  const noise = mad(off.luma, await readLuma(off.page));
  const on = await shoot('scene=gallery&quality=high&g.raytracing=rt-shadows-rtao');
  try {
    assert.deepEqual(on.problems(), []);
    const diff = mad(off.luma, on.luma);
    assert.ok(diff > 4 * noise, `ray tracing changed the frame by ${diff}, noise floor ${noise}`);
  } finally { await off.page.close(); await on.page.close(); }
});

for (const extra of ['', '&g.ao=off']) {
  test(`VXGI stays within 15% of the frame without it${extra && ' (GTAO off)'}`, async () => {
    const off = await shoot(`scene=gallery&quality=high${extra}`);
    const on = await shoot(`scene=gallery&quality=high&g.vxgi=64-voxels${extra}`);
    try {
      assert.deepEqual(on.problems(), []);
      const ratio = mean(on.luma) / mean(off.luma);
      assert.ok(ratio > 0.85 && ratio < 1.15, `VXGI frame is ${ratio}x the frame without it`);
    } finally { await off.page.close(); await on.page.close(); }
  });
}

test('raymarched god rays add nothing at night, when the sun is not shown', async () => {
  const q = 'scene=the-room&quality=high&meter=0&time=1';
  const off = await shoot(`${q}&g.godrays=off`);
  const shadow = await shoot(`${q}&g.godrays=shadow-map-raymarched`);
  try {
    assert.deepEqual(shadow.problems(), []);
    const ratio = mean(shadow.luma) / mean(off.luma);
    assert.ok(ratio > 0.97 && ratio < 1.03, `night frame with raymarched god rays is ${ratio}x the frame without`);
  } finally { await off.page.close(); await shadow.page.close(); }
});
