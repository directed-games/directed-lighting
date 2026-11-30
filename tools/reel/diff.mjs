// Wipe readability check: mean absolute luma difference between sides A and B of each wipe shot, and an
// amplified difference image of the middle frame (where the eye would look for the change).
//   node tools/reel/diff.mjs <platesDir> <outDir> [shot ...]
import { readdir, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const [plates, out, ...only] = process.argv.slice(2);
await mkdir(out, { recursive: true });

const yavg = (a, b) => {
  const r = execFileSync('ffmpeg', ['-v', 'info', '-i', a, '-i', b, '-filter_complex', '[0][1]blend=all_mode=difference,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return r;
};

for (const shot of (await readdir(plates)).sort()) {
  if (only.length && !only.includes(shot)) continue;
  const sides = await readdir(`${plates}/${shot}`);
  if (!(sides.includes('A') && sides.includes('B'))) continue;
  const files = (await readdir(`${plates}/${shot}/A`)).filter((f) => f.endsWith('.jpg')).sort();
  const vals = [];
  for (const f of files) {
    let txt = '';
    try { execFileSync('ffmpeg', ['-v', 'error', '-i', `${plates}/${shot}/A/${f}`, '-i', `${plates}/${shot}/B/${f}`, '-filter_complex', '[0][1]blend=all_mode=difference,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { encoding: 'utf8' }); } catch {}
    txt = execFileSync('sh', ['-c', `ffmpeg -v error -i "${plates}/${shot}/A/${f}" -i "${plates}/${shot}/B/${f}" -filter_complex "[0][1]blend=all_mode=difference,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-" -f null - 2>/dev/null`], { encoding: 'utf8' });
    const m = txt.match(/YAVG=([\d.]+)/);
    if (m) vals.push(Number(m[1]));
  }
  const mid = files[Math.floor(files.length / 2)];
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${plates}/${shot}/A/${mid}`, '-i', `${plates}/${shot}/B/${mid}`, '-filter_complex', '[0][1]blend=all_mode=difference,lutyuv=y=val*6:u=128:v=128,scale=640:-1[d];[0]scale=640:-1[a];[1]scale=640:-1[b];[a][b][d]hstack=inputs=3', `${out}/${shot}-diff.jpg`]);
  const mean = vals.reduce((s, v) => s + v, 0) / Math.max(1, vals.length);
  console.log(`${shot.padEnd(12)} mean |A-B| luma ${mean.toFixed(2)}  per-frame [${vals.map((v) => v.toFixed(1)).join(' ')}]`);
}
void yavg;
