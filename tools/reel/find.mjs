// Shot finder: renders A/B stills for candidate setups and ranks them by how much the setting changes the
// frame. node tools/reel/find.mjs <candidates.mjs> <outDir>
// candidates.mjs default-exports [{ name, path?, ready?, A: query, B: query, cam: {pos,target,fov}, hour, setup? }]
import { mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { start, stop, openShot } from './lib.mjs';

const [file, out] = process.argv.slice(2);
const candidates = (await import(resolve(file))).default;
await mkdir(out, { recursive: true });

function place(api, a) {
  if (a.hour != null) api.daylight.setHour(a.hour);
  if (a.cam && api.controls) {
    api.controls.enableDamping = false;
    api.camera.position.set(...a.cam.pos);
    api.controls.target.set(...a.cam.target);
    api.camera.fov = a.cam.fov || 36;
    api.camera.updateProjectionMatrix();
    api.controls.update();
  }
}

const rows = [];
await start();
try {
  for (const c of candidates) {
    for (const side of ['A', 'B']) {
      const s = await openShot(c.path || '/', c[side], { ready: c.ready || '__directedLighting' });
      await s.run(place, { cam: c.cam, hour: c.hour });
      if (c.setup) await s.run(c.setup, { side, focus: c.focus, range: c.range, yaw: c.yaw, pitch: c.pitch });
      for (let i = 0; i < (c.warm || 90); i++) await s.tick();
      await s.grab(`${out}/${c.name}-${side}.jpg`);
      if (s.errors.length) console.log(`  ! ${c.name}/${side}:`, s.errors[0].slice(0, 140));
      await s.close();
    }
    const a = `${out}/${c.name}-A.jpg`, b = `${out}/${c.name}-B.jpg`;
    const txt = execFileSync('sh', ['-c', `ffmpeg -v error -i "${a}" -i "${b}" -filter_complex "[0][1]blend=all_mode=difference,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-" -f null - 2>/dev/null`], { encoding: 'utf8' });
    const d = Number((txt.match(/YAVG=([\d.]+)/) || [])[1] || 0);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', a, '-i', b, '-filter_complex', '[0][1]blend=all_mode=difference,lutyuv=y=val*6:u=128:v=128,scale=640:-1[d];[0]scale=640:-1[x];[1]scale=640:-1[y];[x][y][d]hstack=inputs=3', `${out}/${c.name}.jpg`]);
    rows.push([c.name, d]);
    console.log(`${c.name.padEnd(28)} |A-B| ${d.toFixed(2)}`);
  }
} finally {
  await stop();
}
