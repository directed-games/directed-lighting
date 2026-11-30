// Renders reel plates: one JPEG sequence per shot side.
//   node tools/reel/capture.mjs <outDir> [--only a,b] [--preview N]
// --preview N grabs every Nth frame only (the clock still runs every frame, so state matches the full render).
import { rm } from 'node:fs/promises';
import { start, stop, openShot } from './lib.mjs';
import { SHOTS, FPS } from './shots.mjs';
import { LOOK_THEMES } from '../../src/presets.js';

const args = process.argv.slice(2);
const out = args[0];
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const only = opt('--only') ? opt('--only').split(',') : null;
const preview = opt('--preview') ? Number(opt('--preview')) : 0;

// ---- look blending (Node side) ----
const mixHex = (a, b, t) => {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (p, s) => (p >> s) & 255;
  const m = (s) => Math.round(ch(pa, s) + (ch(pb, s) - ch(pa, s)) * t);
  return `#${((m(16) << 16) | (m(8) << 8) | m(0)).toString(16).padStart(6, '0')}`;
};
function mix(a, b, t) {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (typeof a === 'string' && typeof b === 'string' && /^#[0-9a-f]{6}$/i.test(a) && /^#[0-9a-f]{6}$/i.test(b)) return mixHex(a, b, t);
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) {
    const o = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (k in a && k in b) o[k] = mix(a[k], b[k], t);
      else o[k] = t < 0.5 ? (a[k] ?? b[k]) : (b[k] ?? a[k]);
    }
    return o;
  }
  return t < 0.5 ? a : b;
}
/** Blended look at u in [0,1] across `ids`, holding on each look for part of its span. */
function lookAt(ids, u) {
  const seg = ids.length - 1;
  const x = Math.min(seg - 1e-6, u * seg);
  const i = Math.floor(x);
  const local = x - i;
  const hold = 0.28; // fraction of each segment spent holding before blending
  const t = local < hold ? 0 : (local - hold) / (1 - hold);
  const k = 0.5 - 0.5 * Math.cos(Math.PI * t);
  const blended = mix(LOOK_THEMES[ids[i]], LOOK_THEMES[ids[i + 1]], k);
  delete blended.weather;
  blended.name = 'reel-blend';
  blended.version = 1;
  return blended;
}

// ---- page side ----
function install(src) {
  // eslint-disable-next-line no-new-func
  window.__shotDrive = src ? new Function(`return (${src})`)() : null;
  window.__shotFrame = async (s) => {
    const a = window.__shotApi;
    if (s.cam) {
      if (a.controls) {
        a.controls.enableDamping = false;
        a.camera.position.set(...s.cam.pos);
        a.controls.target.set(...s.cam.target);
        if (s.cam.fov) { a.camera.fov = s.cam.fov; a.camera.updateProjectionMatrix(); }
        a.controls.update();
      } else if (a.rig && a.rig.camera) {
        const c = a.rig.camera;
        c.position.set(...s.cam.pos);
        c.lookAt(...s.cam.target);
        if (s.cam.fov) { c.fov = s.cam.fov; c.updateProjectionMatrix(); }
      }
    }
    if (s.dropinCam && window.__dropin) window.__dropin.moveCamera(...s.dropinCam);
    if (s.look) a.applyLook(s.look);
    if (window.__shotDrive) window.__shotDrive(a, s);
    window.__vt.tick(s.ms);
    const r = a.renderer || (a.rig && a.rig.renderer);
    const device = r && r.backend && r.backend.device;
    if (device) await device.queue.onSubmittedWorkDone();
  };
}

async function renderSide(shot, side, query) {
  const dir = `${out}/${shot.id}/${side}`;
  await rm(dir, { recursive: true, force: true });
  const s = await openShot(shot.path || '/', query, { ready: shot.ready || '__directedLighting' });
  await s.page.evaluate((key) => { window.__shotApi = window[key]; }, shot.ready || '__directedLighting');
  if (shot.ready === '__dropin') await s.page.evaluate(() => { window.__shotApi = window.__dropin; });
  await s.page.evaluate(install, shot.drive ? shot.drive.toString() : null);
  if (shot.setup) await s.run(shot.setup, { side });

  const frames = Math.round(shot.seconds * FPS);
  const stateAt = (f, warm = false) => {
    const u = frames > 1 ? Math.max(0, f) / (frames - 1) : 0;
    return {
      f: warm ? -1 : f,
      u,
      t: Math.max(0, f) / FPS,
      side,
      ms: 1000 / FPS,
      cam: shot.cam ? shot.cam(u) : null,
      dropinCam: shot.dropinCam ? shot.dropinCam(u) : null,
      look: shot.looks ? lookAt(shot.looks, u) : null,
    };
  };
  const frame = (st) => s.page.evaluate((x) => window.__shotFrame(x), st);

  const warm = shot.prewarm ?? 90;
  for (let i = 0; i < warm; i++) await frame(stateAt(0, true));

  if (shot.still) {
    const extra = (shot.accumulate && shot.accumulate[side]) || 60;
    for (let i = 0; i < extra; i++) await frame(stateAt(0, true));
    await s.grab(`${dir}/00000.jpg`);
  } else {
    for (let f = 0; f < frames; f++) {
      await frame(stateAt(f));
      if (!preview || f % preview === 0 || f === frames - 1) await s.grab(`${dir}/${String(f).padStart(5, '0')}.jpg`);
    }
  }
  if (s.errors.length) console.log(`  ! ${shot.id}/${side} errors:`, s.errors.slice(0, 2).map((e) => e.slice(0, 160)));
  await s.close();
}

await start();
try {
  for (const shot of SHOTS) {
    if (only && !only.includes(shot.id)) continue;
    const t0 = Date.now();
    for (const [side, query] of Object.entries(shot.sides)) await renderSide(shot, side, query);
    console.log(`${shot.id}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
} finally {
  await stop();
}
