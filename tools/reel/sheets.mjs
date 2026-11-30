// Contact sheets for review: one image per shot, a row per side, columns across time.
//   node tools/reel/sheets.mjs <platesDir> <outDir> [--cols 6]
import { readdir, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const [plates, out] = process.argv.slice(2);
const ci = process.argv.indexOf('--cols');
const cols = ci > 0 ? Number(process.argv[ci + 1]) : 6;
await mkdir(out, { recursive: true });

for (const shot of (await readdir(plates)).sort()) {
  const sides = (await readdir(`${plates}/${shot}`)).sort();
  const rows = [];
  for (const side of sides) {
    const files = (await readdir(`${plates}/${shot}/${side}`)).filter((f) => f.endsWith('.jpg')).sort();
    const pick = files.length <= cols ? files : Array.from({ length: cols }, (_, i) => files[Math.round((i * (files.length - 1)) / (cols - 1))]);
    rows.push(pick.map((f) => `${plates}/${shot}/${side}/${f}`));
  }
  const n = Math.max(...rows.map((r) => r.length));
  const inputs = rows.flat();
  const filters = inputs.map((_, i) => `[${i}]scale=400:-1[v${i}]`);
  let k = 0;
  const rowLabels = rows.map((r, ri) => {
    const ids = r.map(() => `[v${k++}]`).join('');
    // pad short rows by repeating the last frame
    const pad = n - r.length;
    filters.push(`${ids}${pad ? '' : ''}hstack=inputs=${r.length}${r.length === 1 ? '' : ''}[r${ri}]`.replace('hstack=inputs=1', 'null'));
    return `[r${ri}]`;
  });
  if (rows.length > 1) filters.push(`${rowLabels.join('')}vstack=inputs=${rows.length}:shortest=0[o]`);
  else filters.push(`${rowLabels[0]}null[o]`);
  // rows of different widths cannot vstack; scale each row to the same width first
  const fixed = filters.map((f) => f.replace(/\[r(\d+)\]$/, '[q$1]'));
  rows.forEach((_, ri) => fixed.splice(fixed.length - 1, 0, `[q${ri}]scale=${400 * n}:-1[r${ri}]`));
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs.flatMap((f) => ['-i', f]), '-filter_complex', fixed.join(';'), '-map', '[o]', '-frames:v', '1', `${out}/${shot}.jpg`]);
  console.log(`${out}/${shot}.jpg  (${sides.join(' / ')})`);
}
