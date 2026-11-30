#!/usr/bin/env node
// Contact sheets for a demo scene: every camera at 1280x720 with the demo UI hidden, one JPEG per
// camera and one tiled sheet per preset (and hour).
//
//   node tools/capture-scene.mjs <sceneId> <outDir> [--presets high,low] [--hours 16.5,21.5]
//        [--cameras shaft,desk] [--query "g.godrays=shadow-map-raymarched&overlay=clipping"] [--tag name]
//        [--view name=x,y,z:tx,ty,tz] [--eval "dl.sky.sun.intensity = 0"]
//
// Files: `<sceneId>__<preset>__<camera>.jpg` and `sheet-<sceneId>-<preset>.jpg`. Without `--hours` each
// camera is shot at its own hour (a camera preset's `hour`, else the scene's default); with `--hours`
// every camera is shot at each listed hour and the hour joins the names (`__h21.5`, `-h21.5`). `--tag`
// joins the names too, so variants (a menu row, an overlay) do not overwrite each other.
//
// Uses the render-test harness (its own Vite server and Google Chrome with WebGPU), `?still=1` so frames
// repeat, the scene's exposure meter as the demo runs it, and waits for a bounce re-bake after an hour
// change. Sheets are tiled with ffmpeg (three across, at half size).
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { startHarness, stopHarness, openPage, renderFrames } from '../tests/render/harness.mjs';

const WIDTH = 1280;
const HEIGHT = 720;
// The rule tools/reel/lib.mjs uses: only the WebGPU canvas stays visible.
const CLEAN_CSS = `
  body > *:not(#viewport):not(canvas) { display: none !important; }
  #viewport, body > canvas { position: fixed !important; inset: 0 !important; }
  canvas { cursor: none !important; }
`;

function parseArgs(argv) {
  const [sceneId, outDir, ...rest] = argv;
  if (!sceneId || !outDir) {
    console.error('usage: node tools/capture-scene.mjs <sceneId> <outDir> [--presets high,low] [--hours 16.5,21.5] [--cameras a,b] [--query q] [--tag name] [--view name=x,y,z:tx,ty,tz] [--eval js]');
    process.exit(2);
  }
  const opts = { sceneId, outDir: resolve(outDir), presets: ['high'], hours: null, cameras: null, query: '', tag: '' };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value == null) throw new Error(`${flag} needs a value`);
    if (flag === '--presets') opts.presets = value.split(',');
    else if (flag === '--hours') opts.hours = value.split(',').map(Number);
    else if (flag === '--cameras') opts.cameras = value.split(',');
    else if (flag === '--query') opts.query = value.replace(/^[?&]/, '');
    else if (flag === '--tag') opts.tag = value;
    else if (flag === '--view') (opts.views ||= []).push(value);
    else if (flag === '--eval') opts.evaluate = value;
    else throw new Error(`unknown option ${flag}`);
  }
  return opts;
}

/** Moves to `cam` at `hour` as a camera button does, then lets the meter and any re-bake settle. */
async function frame(page, cam, hour) {
  await page.evaluate(({ cam, hour }) => {
    const dl = window.__directedLighting;
    dl.tour.stop();
    dl.camera.position.set(...cam.pos);
    dl.controls.target.set(...cam.target);
    dl.controls.update();
    if (Math.abs(dl.daylight.hour - hour) > 1e-3) dl.daylight.setHour(hour);
    const meter = dl.post.exposureMeter;
    if (meter && meter.enabled) meter.notifyCut();
  }, { cam, hour });
  await renderFrames(page, 20);
  for (let frames = 0; frames < 900; frames += 15) {
    const settled = await page.evaluate((hour) => {
      const b = window.__directedLighting.bounce;
      if (!b) return true;
      const d = Math.abs(((b.bakedHour - hour + 36) % 24) - 12);
      return !b.baking && b.bakedHour != null && d < 0.25;
    }, hour);
    if (settled) break;
    await renderFrames(page, 15);
  }
  // Exposure adaptation runs on wall-clock time.
  await renderFrames(page, 120);
}

function tile(files, out) {
  const cols = Math.min(3, files.length);
  const rows = Math.ceil(files.length / cols);
  const w = WIDTH / 2, h = HEIGHT / 2;
  const scaled = files.map((_, i) => `[${i}:v]scale=${w}:${h}[v${i}]`).join(';');
  const layout = files.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) * h}`).join('|');
  const inputs = files.map((_, i) => `[v${i}]`).join('');
  const filter = files.length === 1
    ? `${scaled};[v0]null[out]`
    : `${scaled};${inputs}xstack=inputs=${files.length}:layout=${layout}:fill=black[out]`;
  const args = ['-y', '-loglevel', 'error', ...files.flatMap((f) => ['-i', f]), '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '3', out];
  const r = spawnSync('ffmpeg', args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`ffmpeg failed tiling ${out} (${cols}x${rows})`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  await startHarness();
  const written = [];
  try {
    for (const preset of opts.presets) {
      const query = [`scene=${opts.sceneId}`, 'still=1', `quality=${preset}`, opts.query].filter(Boolean).join('&');
      const { page, problems } = await openPage('/', query, { viewport: { width: WIDTH, height: HEIGHT } });
      try {
        await page.addStyleTag({ content: CLEAN_CSS });
        // `--eval js` runs once in the page after load, with `dl` = window.__directedLighting (look-dev).
        if (opts.evaluate) await page.evaluate((src) => new Function('dl', src)(window.__directedLighting), opts.evaluate);
        const { cameras: sceneCameras, defaultHour } = await page.evaluate(() => ({ cameras: window.__directedLighting.cameras, defaultHour: window.__directedLighting.defaultHour }));
        // `--view name=x,y,z:tx,ty,tz` adds an ad-hoc camera (for look-dev; not in the scene's table).
        const cameras = { ...sceneCameras };
        for (const v of opts.views || []) {
          const [name, spec] = v.split('=');
          const [pos, target] = spec.split(':').map((p) => p.split(',').map(Number));
          cameras[name] = { pos, target };
          if (opts.cameras && !opts.cameras.includes(name)) opts.cameras.push(name);
        }
        const keys = (opts.cameras || Object.keys(cameras)).filter((k) => {
          if (!cameras[k]) console.warn(`# no camera "${k}" in ${opts.sceneId}`);
          return !!cameras[k];
        });
        for (const hour of opts.hours || [null]) {
          const suffix = `${hour == null ? '' : `__h${hour}`}${opts.tag ? `__${opts.tag}` : ''}`;
          const shots = [];
          for (const key of keys) {
            const cam = cameras[key];
            await frame(page, cam, hour ?? cam.hour ?? defaultHour);
            const file = resolve(opts.outDir, `${opts.sceneId}__${preset}__${key}${suffix}.jpg`);
            await page.screenshot({ path: file, type: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
            shots.push(file);
            console.log(`# ${file}`);
          }
          const sheet = resolve(opts.outDir, `sheet-${opts.sceneId}-${preset}${suffix.replace(/__/g, '-')}.jpg`);
          tile(shots, sheet);
          written.push(sheet);
          console.log(`# sheet ${sheet}`);
        }
        const issues = problems();
        if (issues.length) console.warn(`# ${preset}: page problems: ${JSON.stringify(issues)}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await stopHarness();
  }
  console.log(written.join('\n'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
