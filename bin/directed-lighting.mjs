#!/usr/bin/env node
// CLI helper for directed-lighting:
//   npx directed-lighting validate <look.json>       Validate a Look Preset JSON file
//   npx directed-lighting themes                     List built-in Look Themes
//   npx directed-lighting check --url <url> [...]    Run headless Playwright WebGPU audit & capture
import { readFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOK_THEMES, validateLookPreset } from '../src/presets.js';

// Console errors that point to WebGPU, Dawn, Three.js rendering, TSL shaders, or directed-lighting.
// Unrelated game/app console errors (analytics, auth, audio, API 404s) are reported as warnings
// unless --strict-console is passed.
const LIGHTING_CONSOLE_TEXT = /\b(webgpu|wgpu|wgsl|gpu(?:device|pipeline|renderpipeline|computepipeline|shadermodule|canvas|buffer|texture|sampler|commandencoder|renderpass|bindgroup|adapter|queue|validationerror|outofmemoryerror|internalerror|devicelostinfo)|validation error|shader module|shadermodule|renderpipeline|computepipeline|renderpassencoder|commandbuffer|commandencoder|bindgroup|pipelinelayout|color attachment|maxcolorattachmentbytespersample|maxsamplerspershaderstage|sampled textures|number of samplers|per stage|while validating|while encoding|parsing wgsl|binding size|bind group|pipeline layout|device lost|three\.|webgpurenderer|nodematerial|nodebuilder|tsl|shadowmap|rendertarget|postprocessing|pmrem|cubecamera|directed-lighting)\b/i;
const LIGHTING_CONSOLE_URL = /(?:^|\/)(?:directed-lighting\/src\/|three(?:\/|[_.-]))/i;

/**
 * Returns true when a browser `console.error` message (or its source URL) is related to WebGPU,
 * Three.js rendering/shaders, or directed-lighting itself.
 */
export function isLightingConsoleError(text = '', url = '') {
  if (LIGHTING_CONSOLE_TEXT.test(String(text))) return true;
  if (url && LIGHTING_CONSOLE_URL.test(String(url))) return true;
  return false;
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
await main();
}

async function main() {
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
  check [options]          Open a page in a real browser, run rig.check(), save a screenshot + audit.json
                           (requires playwright, or playwright-core with Google Chrome). Exits 1 when a check
                           fails or the page logs a WebGPU/Three.js/lighting console error or throws, 2 when no rig is found. The page must expose its rig: create it with
                           { debug: true } or open the page with ?dl-debug=1 in the URL.
    --url <url>            Target page URL (default: http://127.0.0.1:8785/?still=1)
    --out <dir>            Output directory for screenshot + audit.json (default: ./audit-out)
    --max-draw-calls <n>   Fail if draw calls exceed N (default: 400; only for pages without rig.check)
    --max-samplers <n>     Fail if any material exceeds N WebGPU samplers (default: 16; same)
    --wait-ms <n>          Extra settle time in ms after the rig and 60 frames are ready (default: 0)
    --frames-timeout-ms <n>  Give up if 60 frames do not render in N ms (default: 30000)
    --strict-console       Fail on every console.error, including ones unrelated to WebGPU/lighting
  Exit codes: 0 pass; 1 a check or budget failed, or the page threw an error; 2 could not run (no
  browser driver, browser launch failed, URL unreachable, no rig found, frames timed out, or reading
  the rig threw).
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
  const waitMs = Number(flag('--wait-ms', 0));
  const framesTimeoutMs = Number(flag('--frames-timeout-ms', 30_000));
  const strictConsole = hasFlag('--strict-console');

  // `playwright` first (bundles its own Chromium); else `playwright-core` driving installed Google Chrome.
  let chromium;
  let launchOptions = { headless: !hasFlag('--headed'), args: ['--enable-unsafe-webgpu'] };
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    try {
      ({ chromium } = await import('playwright-core'));
      launchOptions = { ...launchOptions, channel: 'chrome' };
    } catch {
      console.error('directed-lighting check: no browser driver is installed. Cause: the command drives a real browser through Playwright, and neither `playwright` nor `playwright-core` resolves from this project. Fix: run `npm i -D playwright` (bundles Chromium; then `npx playwright install chromium`), or run `npm i -D playwright-core` with Google Chrome installed.');
      process.exit(2);
    }
  }

  mkdirSync(outDir, { recursive: true });
  let browser;
  try {
    browser = await chromium.launch(launchOptions);
  } catch (err) {
    console.error(`directed-lighting check: the browser did not start (${String(err.message).split('\n')[0]}). Cause: Playwright could not launch ${launchOptions.channel ? 'Google Chrome' : 'Chromium'}. Fix: ${launchOptions.channel ? 'install Google Chrome, or run `npm i -D playwright` and `npx playwright install chromium`' : 'run `npx playwright install chromium`'}.`);
    process.exit(2);
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    const consoleErrors = [];
    const otherConsoleErrors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // WebGPU validation errors (a pipeline the device's limits reject, for example) arrive as console
    // errors, not page errors, and leave the frame broken. Unrelated game/app console errors are
    // logged as warnings unless --strict-console is set. A missing favicon is the browser's, not the game's.
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const where = (m.location && m.location().url) || '';
      if (/\/favicon\.ico$/.test(where)) return;
      const text = m.text().replace(/\s+/g, ' ').slice(0, 300);
      if (strictConsole || isLightingConsoleError(text, where)) consoleErrors.push(text);
      else otherConsoleErrors.push(text);
    });
    try {
      await page.goto(url, { waitUntil: 'load' });
    } catch (err) {
      console.error(`directed-lighting check: could not open ${url} (${String(err.message).split('\n')[0]}). Cause: nothing is serving that address, or it refused the connection. Fix: start the dev server for the game, then pass its address with --url <url>.`);
      await browser.close();
      process.exit(2);
    }

    // Wait for the rig: up to 60 s for the global, then 60 frames so the first frames have drawn.
    let found = true;
    try {
      await page.waitForFunction(() => !!window.__directedLighting, null, { timeout: 60_000, polling: 100 });
    } catch {
      found = false;
    }
    if (!found) {
      console.error(`No directed-lighting rig found at ${url}. Create the rig with { debug: true } or add ?dl-debug=1 to the URL.`);
      await browser.close();
      process.exit(2);
    }
    // 60 frames, raced against a timeout: a throttled or stalled page never fires requestAnimationFrame.
    let timer;
    const framesTimedOut = Symbol('timeout');
    const frames = page.evaluate(() => new Promise((done) => {
      let n = 0;
      const tick = () => (++n >= 60 ? done() : requestAnimationFrame(tick));
      requestAnimationFrame(tick);
    })).catch((err) => err);
    const timeout = new Promise((done) => { timer = setTimeout(() => done(framesTimedOut), framesTimeoutMs); });
    const framesResult = await Promise.race([frames, timeout]);
    clearTimeout(timer);
    if (framesResult === framesTimedOut || framesResult instanceof Error) {
      const why = framesResult === framesTimedOut ? `60 frames did not render within ${framesTimeoutMs / 1000} s` : String(framesResult.message).split('\n')[0];
      console.error(`directed-lighting check: the page at ${url} did not render frames (${why}). Cause: the tab is throttled or hidden (a backgrounded --headed window), the render loop is stalled, or the page navigated away. Fix: run without --headed, make sure the page calls rig.render() every frame, and check the page opens normally in Chrome.`);
      await browser.close();
      process.exit(2);
    }
    if (waitMs > 0) await page.waitForTimeout(waitMs);

    let report;
    try {
      report = await page.evaluate(() => {
        const dl = window.__directedLighting;
        return {
          sceneId: dl.sceneId || null,
          audit: typeof dl.audit === 'function' ? dl.audit() : null,
          samplers: typeof dl.inspectMaterials === 'function' ? dl.inspectMaterials() : null,
          check: typeof dl.check === 'function' ? dl.check() : null,
        };
      });
    } catch (err) {
      console.error(`directed-lighting check: reading the rig failed (${String(err.message).split('\n')[0]}). Cause: rig.check(), audit() or inspectMaterials() threw in the page, or the page navigated or reloaded during the check. Fix: call rig.check() in the browser console on that page to see the error, and make sure the page is not reloading.`);
      await browser.close();
      process.exit(2);
    }
    if (!report.check) console.error('directed-lighting check: window.__directedLighting has no check() function, so rig.check() was skipped; only draw-call and sampler budgets were checked. Fix: create the rig with { debug: true } (or open the page with ?dl-debug=1) to run every check.');

    await page.screenshot({ path: resolve(outDir, 'still.png') });
    writeFileSync(resolve(outDir, 'audit.json'), JSON.stringify({ url, errors, consoleErrors, otherConsoleErrors, report }, null, 2));

    const failures = [];
    let draws, overSamplers;
    if (errors.length) failures.push(`Page errors: ${errors.join('; ')}`);
    if (consoleErrors.length) {
      const unique = [...new Set(consoleErrors)];
      failures.push(`Console errors: ${unique.join('; ')}`);
      console.log(`FAIL console: the page logged ${unique.length} distinct lighting/WebGPU console error(s), e.g. "${unique[0]}". Cause: WebGPU validation errors (such as device limits the kit's passes need) and shader/renderer errors are logged, not thrown. Fix: open the page in Chrome, read the console, and fix each error; for a WebGPU limit or shadow error, run rig.check() and apply the 'renderer' item's fix.`);
    }
    if (otherConsoleErrors.length) {
      const uniqueOther = [...new Set(otherConsoleErrors)];
      console.log(`WARN console: ignored ${uniqueOther.length} console error(s) unrelated to lighting/WebGPU, e.g. "${uniqueOther[0]}". Pass --strict-console to fail on every console error.`);
    }
    const checkReport = report.check;
    if (checkReport) {
      // The rig's own check covers the budgets; print each problem with its fix.
      for (const item of checkReport.items) {
        if (item.status !== 'fail' && item.status !== 'warn') continue;
        console.log(`${item.status.toUpperCase()} ${item.id}: ${item.message}${item.fix ? `\n  Fix: ${item.fix}` : ''}`);
      }
      if (checkReport.ok === false) failures.push('rig.check() reported failures (see above)');
    } else {
      draws = report.audit?.lastFrame?.drawCalls ?? report.audit?.frame?.drawCalls ?? 0;
      if (draws > maxDrawCalls) failures.push(`Draw calls ${draws} > budget ${maxDrawCalls}`);
      overSamplers = report.samplers?.overBudget ?? 0;
      if (overSamplers > 0) failures.push(`${overSamplers} material(s) exceed ${maxSamplers}-sampler WebGPU budget`);
    }

    console.log(JSON.stringify({ ok: failures.length === 0, url, outDir, ...(checkReport ? {} : { draws, overSamplers }), failures }, null, 2));
    await browser.close();
    process.exit(failures.length ? 1 : 0);
  } finally {
    await browser.close();
  }
}

console.error(`Unknown command: ${cmd}. Run \`directed-lighting --help\`.`);
process.exit(2);
}
