// End-to-end WebGPU browser verification for todo.md sections 2, 3, and 4 on the repeatable
// sunlit-street-to-dim-room walk (`demo/walk.html`, public exports only):
// - Section 2: outdoor camera watching character enter dim room (warm bounce on face + local room reflection on metal)
// - Section 3: GPU pre-tonemap exposure metering (dark wall -> bright window -> outdoors -> frame-1 cut indoors)
// - Section 4: WebGPU per-pass timing + lighting budget preserving resolution during a CPU-only physics spike
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopHarness, openPage, renderFrames } from './harness.mjs';

before(startHarness);
after(stopHarness);

const openWalk = (query = '') => openPage('/walk.html', query, { ready: '__walkHarness' });

/** Reads mean RGB in a square patch around canvas pixel (cx, cy) inside rAF before swapchain present. */
async function readPatchRGB(page, cx, cy, halfSize = 10) {
  return page.evaluate(({ x, y, r }) => new Promise((done) => {
    requestAnimationFrame(() => {
      const src = window.__directedLighting?.renderer?.domElement || document.querySelector('canvas');
      const c = document.createElement('canvas');
      c.width = src.width;
      c.height = src.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(src, 0, 0);
      const x0 = Math.max(0, Math.min(c.width - 1, x - r));
      const y0 = Math.max(0, Math.min(c.height - 1, y - r));
      const w = Math.max(1, Math.min(c.width - x0, r * 2));
      const h = Math.max(1, Math.min(c.height - y0, r * 2));
      const data = ctx.getImageData(x0, y0, w, h).data;
      let sr = 0, sg = 0, sb = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) {
        sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; n++;
      }
      done({
        r: sr / n,
        g: sg / n,
        b: sb / n,
        luma: (0.2126 * sr + 0.7152 * sg + 0.0722 * sb) / n,
      });
    });
  }), { x: cx, y: cy, r: halfSize });
}

test('Section 2: outdoor camera sees warm indoor bounce on character face and local room reflection on chrome prop', async () => {
  const { page, problems } = await openWalk('view=outdoor-observer&meter=0&quality=high');
  try {
    // Move character inside the room while camera stays outdoors
    await page.evaluate(() => { window.__walkHarness.setCharacterZ(0.2); });
    await renderFrames(page, 25);

    const coords = await page.evaluate(() => ({
      face: window.__walkHarness.projectToPixel('face'),
      metal: window.__walkHarness.projectToPixel('metal'),
      probeCount: window.__walkHarness.rig.probes.length,
      reflCount: window.__walkHarness.rig.reflectionProbes.probes.length,
      selId: window.__walkHarness.rig.selectReflectionAt({ x: 1.9, y: 1.4, z: -0.6 }).primary?.id,
    }));
    assert.equal(coords.probeCount, 1);
    assert.equal(coords.reflCount, 1);
    assert.equal(coords.selId, 'room-probe');

    const faceWithProbes = await readPatchRGB(page, coords.face.x, coords.face.y, 12);
    const metalWithLocal = await readPatchRGB(page, coords.metal.x, coords.metal.y, 14);

    // Character face inside room receives visible warm bounce (R > B, non-black)
    assert.ok(faceWithProbes.luma > 18, `expected character face inside room to be lit by bounce/lamp, got luma ${faceWithProbes.luma.toFixed(1)}`);
    assert.ok(faceWithProbes.r > faceWithProbes.b, `expected warm bounce on face (R=${faceWithProbes.r.toFixed(1)} > B=${faceWithProbes.b.toFixed(1)})`);

    // Polished metal inside room reflects warm room tones (not pure blue outdoor sky)
    assert.ok(metalWithLocal.luma > 12, `expected polished chrome prop to reflect room, got luma ${metalWithLocal.luma.toFixed(1)}`);
    assert.ok(metalWithLocal.r >= metalWithLocal.b * 0.95, `expected warm room reflection on metal (R=${metalWithLocal.r.toFixed(1)}, B=${metalWithLocal.b.toFixed(1)})`);
    assert.deepEqual(problems(), []);
  } finally {
    await page.close();
  }
});

test('Section 3: GPU scene exposure meter adapts dark-wall -> window -> outdoors and snaps on frame 1 of an indoor cut', async () => {
  const { page, problems } = await openWalk('view=dark-wall&meter=1&quality=high');
  try {
    // 1. Stare at dark rear wall until exposure adapts up
    await renderFrames(page, 45);
    const darkWall = await page.evaluate(() => window.__walkHarness.readExposureAsync());
    assert.ok(darkWall.frame > 10, `GPU exposure meter did not run (frame=${darkWall.frame})`);

    // 2. Turn toward the bright sunlit window — meanLuma rises and adapted gain drops
    await page.evaluate(() => window.__walkHarness.setView('bright-window'));
    await renderFrames(page, 6);
    const midWindow = await page.evaluate(() => window.__walkHarness.readExposureAsync());
    await renderFrames(page, 40);
    const settledWindow = await page.evaluate(() => window.__walkHarness.readExposureAsync());

    assert.ok(settledWindow.meanLuma > darkWall.meanLuma * 1.25, `window should meter brighter than dark wall (${settledWindow.meanLuma.toFixed(3)} vs ${darkWall.meanLuma.toFixed(3)})`);
    assert.ok(settledWindow.gain < darkWall.gain, `exposure gain should drop when turning toward bright window (${settledWindow.gain.toFixed(3)} vs ${darkWall.gain.toFixed(3)})`);
    // Smooth adaptation: mid-turn should sit between dark-wall gain and settled target (or moving toward it)
    assert.ok(midWindow.gain <= darkWall.gain + 0.05, 'exposure moved wrong direction on bright window turn');

    // 3. Walk outside into direct sunlight — exposure adapts down further while keeping sky highlights within limits
    await page.evaluate(() => window.__walkHarness.setView('outdoor-street'));
    await renderFrames(page, 45);
    const outdoors = await page.evaluate(() => window.__walkHarness.readExposureAsync());
    assert.ok(outdoors.gain >= 0.24 && outdoors.gain <= 4.01, `outdoor gain out of limits: ${outdoors.gain}`);
    assert.ok(outdoors.gain < darkWall.gain, `outdoor sun gain (${outdoors.gain.toFixed(3)}) should stay lower than dark wall (${darkWall.gain.toFixed(3)})`);

    // 4. Hard camera cut directly indoors: FIRST rendered frame after notifyCameraCut() must snap immediately!
    await page.evaluate(() => window.__walkHarness.setView('cut-indoors', { cut: true }));
    await renderFrames(page, 2);
    const afterCut = await page.evaluate(() => window.__walkHarness.readExposureAsync());
    assert.ok(
      Math.abs(afterCut.gain - afterCut.targetGain) < 0.15,
      `expected frame-1 camera-cut snap (gain=${afterCut.gain.toFixed(3)} vs target=${afterCut.targetGain.toFixed(3)})`,
    );
    assert.ok(afterCut.gain > outdoors.gain * 1.05, `cut indoors should brighten immediately from outdoor gain (${afterCut.gain.toFixed(3)} vs ${outdoors.gain.toFixed(3)})`);
    assert.deepEqual(problems(), []);
  } finally {
    await page.close();
  }
});

test('Section 4: GPU lighting budget preserves resolution during a CPU-only physics spike and reports per-pass timings & p99', async () => {
  const { page, problems } = await openWalk('view=outdoor-observer&budget=25&quality=high');
  try {
    // Warm steady baseline
    await renderFrames(page, 20);
    const before = await page.evaluate(() => window.__walkHarness.budgetReport());
    const baseScale = before.scales.renderScale;

    // Inject a 25ms CPU-only physics stall per frame while GPU stays well under the 25ms GPU lighting budget
    await page.evaluate(() => window.__walkHarness.setCpuSpikeMs(25));
    await renderFrames(page, 24);
    const duringSpike = await page.evaluate(() => window.__walkHarness.budgetReport());
    await page.evaluate(() => window.__walkHarness.setCpuSpikeMs(0));

    assert.ok(duringSpike.p99FrameMs >= 20, `expected CPU physics spike to appear in p99FrameMs, got ${duringSpike.p99FrameMs}`);
    if (duringSpike.gpuTimingSupported && duringSpike.gpuMs > 0) {
      // GPU lighting stayed within budget -> scaler MUST preserve full render resolution!
      assert.equal(
        duringSpike.scales.renderScale,
        baseScale,
        `CPU-only physics spike dropped renderScale from ${baseScale} to ${duringSpike.scales.renderScale} despite GPU=${duringSpike.gpuMs}ms < budget=${duringSpike.budgetMs}ms`,
      );
    }

    // Run clean walk frames to collect realistic per-pass timings & p99 benchmark metrics
    await page.evaluate(() => {
      window.__walkHarness.rig.profiler?.reset();
      window.__walkHarness.setWalking(true);
    });
    await renderFrames(page, 40);
    const bench = await page.evaluate(() => window.__walkHarness.budgetReport());
    assert.ok(bench.p50FrameMs > 0 && bench.p99FrameMs >= bench.p50FrameMs, 'invalid frame percentiles');
    assert.equal(bench.backend, 'webgpu');
    assert.deepEqual(problems(), []);
  } finally {
    await page.close();
  }
});
