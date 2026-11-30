// Composites plates + overlays into finished video.
//   node tools/reel/compose.mjs <platesDir> <outFile.mp4> [--cut master|x|github] [--frames a-b] [--stills dir]
// --stills writes JPEGs of the listed frames instead of encoding (for review).
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const [plates, outFile] = args;
const opt = (k, d = null) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const cut = opt('--cut', 'master');
const stills = opt('--stills');
const range = opt('--frames');

const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.jpg': 'image/jpeg' };
const server = createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = url.startsWith('/plates/') ? join(resolve(plates), url.slice(8)) : join(HERE, url === '/' ? 'compose.html' : url);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('favicon.ico')) problems.push(`HTTP ${r.status()} ${r.url()}`); });
await page.goto(`${origin}/compose.html?cut=${cut}`);
await page.waitForFunction(() => window.reelReady && window.reel, null, { polling: 100 });
const total = await page.evaluate(() => window.reel.total);

let [from, to] = [0, total - 1];
if (range) [from, to] = range.split('-').map(Number);

const shot = async () => page.screenshot({ type: 'jpeg', quality: 95, clip: { x: 0, y: 0, width: 1920, height: 1080 } });
const render = async (i) => {
  await page.evaluate((n) => window.reel.renderFrame(n), i);
  if (problems.length) throw new Error(`frame ${i}: ${problems.join(' | ')}`);
};

const t0 = Date.now();
if (stills) {
  await mkdir(stills, { recursive: true });
  const list = range && range.includes(',') ? range.split(',').map(Number) : null;
  const frames = list || Array.from({ length: to - from + 1 }, (_, k) => from + k);
  for (const i of frames) { await render(i); await writeFile(`${stills}/${String(i).padStart(5, '0')}.jpg`, await shot()); }
  console.log(`${frames.length} stills in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} else {
  await mkdir(dirname(resolve(outFile)), { recursive: true });
  const enc = {
    master: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '60'],
    x: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-maxrate', '24M', '-bufsize', '48M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '60'],
    github: ['-vf', 'scale=1280:720:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-maxrate', '2.4M', '-bufsize', '4.8M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30'],
  }[cut];
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', '60', '-c:v', 'mjpeg', '-i', '-', ...enc, '-movflags', '+faststart', outFile], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((r, j) => ff.on('close', (c) => (c === 0 ? r() : j(new Error(`ffmpeg exited ${c}`)))));
  for (let i = from; i <= to; i++) {
    await render(i);
    const buf = await shot();
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 600 === 0) console.log(`  ${cut}: frame ${i}/${to} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }
  ff.stdin.end();
  await done;
  console.log(`${outFile}: ${to - from + 1} frames in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

await browser.close();
server.close();
