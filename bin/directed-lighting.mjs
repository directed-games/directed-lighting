#!/usr/bin/env node
// CLI helper for directed-lighting:
//   npx directed-lighting validate <look.json>       Validate a Look Preset JSON file
//   npx directed-lighting themes                     List built-in Look Themes
//   npx directed-lighting check --url <url> [...]    Run headless Playwright WebGPU audit & capture
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LOOK_THEMES, validateLookPreset } from '../src/presets.js';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';

function flag(name, fallback = null) {
  const idx = args.indexOf(name);
  if (idx === -1) return fallback;
  return args[idx + 1] ?? true;
}

function hasFlag(name) {
  return args.includes(name);
}

if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`directed-lighting CLI

Commands:
  validate <file.json>     Validate a Look Preset JSON against schemas/look.schema.json rules
  themes                   List built-in art-directed Look Themes
  check [options]          Capture deterministic still & check draw-call/sampler budgets (requires playwright)
    --url <url>            Target demo/app URL (default: http://127.0.0.1:8785/?still=1)
    --out <dir>            Output directory for screenshot + audit.json (default: ./audit-out)
    --max-draw-calls <n>   Fail if draw calls exceed N (default: 400)
    --max-samplers <n>     Fail if any material exceeds N WebGPU samplers (default: 16)
    --wait-ms <n>          Settle time in ms before capture (default: 2500)
`);
  process.exit(0);
}

if (cmd === 'themes') {
  for (const [id, theme] of Object.entries(LOOK_THEMES)) {
    console.log(`${id.padEnd(24)} hour=${String(theme.hour).padEnd(6)} weather=${theme.weather.padEnd(9)} ${theme.description}`);
  }
  process.exit(0);
}

if (cmd === 'validate') {
  const target = args[1];
  if (!target) {
    console.error('Usage: directed-lighting validate <look.json>');
    process.exit(2);
  }
  try {
    const raw = readFileSync(resolve(process.cwd(), target), 'utf8');
    const json = JSON.parse(raw);
    const result = validateLookPreset(json);
    if (!result.valid) {
      console.error(`INVALID look preset (${target}):`);
      for (const e of result.errors) console.error(`  - ${e}`);
      process.exit(1);
    }
    console.log(`VALID look preset: "${json.name || target}" (version ${json.version})`);
    process.exit(0);
  } catch (err) {
    console.error(`Failed to read/parse ${target}: ${err.message}`);
    process.exit(1);
  }
}

if (cmd === 'check') {
  const url = flag('--url', 'http://127.0.0.1:8785/?still=1');
  const outDir = resolve(process.cwd(), String(flag('--out', 'audit-out')));
  const maxDrawCalls = Number(flag('--max-draw-calls', 400));
  const maxSamplers = Number(flag('--max-samplers', 16));
  const waitMs = Number(flag('--wait-ms', 2500));

  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    console.error('Playwright is not installed. Run `npm i -D playwright` to use `directed-lighting check`.');
    process.exit(2);
  }

  mkdirSync(outDir, { recursive: true });
  const browser = await playwright.chromium.launch({
    headless: !hasFlag('--headed'),
    args: ['--enable-unsafe-webgpu', '--use-gl=angle'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(waitMs);

    const report = await page.evaluate(() => {
      const dl = window.__directedLighting;
      if (!dl) return null;
      return {
        sceneId: dl.sceneId || null,
        audit: typeof dl.audit === 'function' ? dl.audit() : null,
        samplers: dl.inspectMaterials ? dl.inspectMaterials() : null,
      };
    });

    await page.screenshot({ path: resolve(outDir, 'still.png') });
    writeFileSync(resolve(outDir, 'audit.json'), JSON.stringify({ url, errors, report }, null, 2));

    const failures = [];
    if (errors.length) failures.push(`Page errors: ${errors.join('; ')}`);
    const draws = report?.audit?.frame?.drawCalls ?? 0;
    if (draws > maxDrawCalls) failures.push(`Draw calls ${draws} > budget ${maxDrawCalls}`);
    const overSamplers = report?.samplers?.overBudget ?? 0;
    if (overSamplers > 0) failures.push(`${overSamplers} material(s) exceed ${maxSamplers}-sampler WebGPU budget`);

    console.log(JSON.stringify({ ok: failures.length === 0, url, outDir, draws, overSamplers, failures }, null, 2));
    process.exit(failures.length ? 1 : 0);
  } finally {
    await browser.close();
  }
}

console.error(`Unknown command: ${cmd}. Run \`directed-lighting --help\`.`);
process.exit(2);
