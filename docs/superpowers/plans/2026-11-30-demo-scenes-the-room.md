# Demo Scenes: Asset Pipeline and The Room — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the scene demo a pinned, fetched asset pipeline and its first authored-asset scene, The Room, with a demo host that can light an interior.

**Architecture:** Poly Haven files are listed in a committed manifest and fetched into a gitignored folder Vite serves. The Room is a code-built shell (walls, window, door, lane) dressed with fetched materials and props, registered as the demo's first scene in place of Cathedral. `demo/main.js` gains opt-in, per-scene behaviour through three small host modules: scene options (own sky, day keys, shadow reach), bounce (probe grid and reflection probe, re-baked when the hour moves), and volume effects; plus frame-metered exposure.

**Tech Stack:** three.js r187 (`three/webgpu`, `three/tsl`, `three/addons`), Vite, vitest (Node, no GPU), `node:test` + `playwright-core` driving Google Chrome with WebGPU.

**Spec:** `docs/superpowers/specs/2026-11-30-demo-scenes-the-room-design.md`. Read it before any task. Where this plan and the spec differ, the difference is listed under "Deviations from the spec" and the plan wins.

## Global Constraints

- three.js r187, WebGPU. Import only from `three/webgpu`, `three/tsl`, `three/addons/...`, never bare `three`.
- **No change under `src/`, `types/`, `INTEGRATION.md` or `bin/`.** The host uses public exports from `src/index.js` only. If something needs a kit change, stop and raise it.
- **Work in a git worktree on branch `demo-scenes-the-room`**, created from the current `kit-fixes` head. Another session (Lamplighter) is working in the main checkout. Do not touch `demo/journey/`, `demo/journey.html`, `tests/journey.test.js`, `tests/render/journey.test.mjs`.
- No third-party asset file is committed. `demo/public/assets/` is gitignored.
- At most 60 MB fetched for The Room, all at Poly Haven's `1k` resolution, JPG textures.
- 16 samplers per shader stage. The Room budget per prop material: 3 own maps + DFG 1 + environment 1 + one shadow map 1 + one shadowed spot 1 + probe grid 1 = 8.
- Exactly one probe grid in The Room, created in `build()` and never added, removed or hidden afterwards.
- Light counts are fixed at creation. Practicals use `createLampPools` and `createIESSpotLight`.
- The other four registered scenes (`fog-monolith`, `neon-alley`, `gallery`, `field-glb`) must build with the same options and render as before. Every new host behaviour is opt-in through a scene META field or a field on the object `build()` returns.
- `npm test` passes with no network and no `demo/public/assets/` folder.
- Option keys use British `colour`.
- Commit messages carry no `Co-Authored-By` line and no other AI attribution.
- Render-test thresholds stated in the spec are fixed. Region rectangles and thresholds the spec leaves open are measured during the task and written into the test as named constants with the measured value in a comment.

## Deviations from the spec

1. **Only the god-ray tests move off Cathedral.** The spec says the ray-tracing and VXGI kit-fix tests run on Cathedral. They run on `gallery` and stay there.
2. **The Room's probe grid is not tinted by the hour.** The spec says "between bakes the kit's existing tint carries the level". `createDaylight` scales a passed grid's `intensity` and `ctx.probeTint` for a bake-once grid. A grid re-baked at the current hour already holds that hour's light, so tinting it again would dim lamp bounce to the night level. The Room's grid is therefore not passed to `createDaylight({ probes })` and carries its own white tint uniform. Between bakes the bounce is stale by at most the re-bake threshold.
3. **Volume effects are opt-in** (`volumeEffects: true` in a scene's META). `fog-monolith` already declares zones; applying their fog scale unasked would change its look.

## Review Focus

Most likely first. Each has a pinning test in the task named.

1. **Assets missing in the browser** (fresh clone, Vite started directly): the demo's status line names the file and says to run `npm run assets`; it does not show an empty room or hang on the loader. Task 2 (loader), Task 4 Step 9 (in the browser).
2. **Interrupted download leaves a truncated file:** the next `npm run assets` replaces it; a wrong file is never left at its final path. Task 1.
3. **Hand-edited manifest** with a path that escapes the asset folder or a URL off `dl.polyhaven.org`: rejected before anything is written or fetched. Task 1.
4. **Offline with a complete cache:** `npm run assets` exits 0 and makes no network call, so `dev` and `test:render` work offline. Task 1.
5. **Hour changing continuously** (slider drag, `?day=`): a re-bake in progress always finishes, and a new one never starts sooner than the rate limit, so the bounce converges instead of restarting forever. Task 5.

---

## File Structure

| File | Responsibility |
|---|---|
| `tools/assets/lib.mjs` (create) | Manifest validation, sync (download, verify, skip), markdown listing. No CLI, no globals; `fetch` is injected. |
| `tools/assets/fetch.mjs` (create) | CLI for `npm run assets`: reads the manifest, calls `syncAssets`, prints, sets exit code. |
| `tools/assets/add.mjs` (create) | CLI: adds one Poly Haven asset to the manifest from its id, then rewrites `demo/ASSETS.md`. |
| `demo/assets.manifest.json` (create) | The pinned asset list. |
| `demo/ASSETS.md` (create) | Generated credits and licence listing. |
| `demo/assets.js` (create) | Browser loader: models and texture sets by id, loud errors. |
| `demo/host/sceneOptions.js` (create) | `resolveSceneOptions`: merges a scene's META overrides with preset and URL. Pure. |
| `demo/host/bounce.js` (create) | `createBounceScheduler`: decides when to re-bake. Pure logic, injected bake and capture. |
| `demo/host/volumes.js` (create) | `applyVolumeSample`: writes a lighting-volume sample to fog scale and probe tint. |
| `demo/scenes/theRoom.js` (create) | `THE_ROOM_META`, `buildTheRoomScene`. |
| `demo/scenes/theRoomLayout.js` (create) | Room dimensions, openings, prop placements, camera table, day keys. Data only, no three.js objects. |
| `demo/scenes/index.js`, `demo/main.js` (modify) | Registry; host wiring. |
| `demo/scenes/cathedralWow.js` (delete) | |
| `tests/assets.test.js`, `tests/demoHost.test.js` (create) | Unit tests (vitest). |
| `tests/render/room.test.mjs` (create) | The spec's measured success criteria. |
| `tests/render/harness.mjs` (modify) | `beforeLoad` hook on `openPage`; linear-luma helpers. |
| `tools/capture-scene.mjs` (create) | Captures every camera of a scene at chosen presets and tiles contact sheets for review. |

---

### Task 1: Asset manifest and fetch script

**Files:**
- Create: `tools/assets/lib.mjs`, `tools/assets/fetch.mjs`, `tools/assets/add.mjs`, `demo/assets.manifest.json`, `demo/ASSETS.md`
- Modify: `package.json` (scripts), `.gitignore`
- Test: `tests/assets.test.js`

**Interfaces:**
- Produces, from `tools/assets/lib.mjs`:
  - `ASSET_HOST = 'dl.polyhaven.org'`
  - `validateManifest(manifest) -> string[]` (empty when valid)
  - `async syncAssets({ manifest, dir, fetchImpl = fetch, log = () => {} }) -> { downloaded: string[], skipped: string[] }`; throws `AssetError` (has `.file`) on a size or MD5 mismatch, a failed request, or an invalid manifest.
  - `manifestToMarkdown(manifest) -> string`
- Manifest shape:
  ```json
  { "version": 1, "source": "https://polyhaven.com", "licence": "CC0-1.0",
    "assets": [ { "id": "metal_office_desk", "type": "model", "resolution": "1k",
      "files": [ { "path": "models/metal_office_desk/metal_office_desk_1k.gltf",
                   "url": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/metal_office_desk/metal_office_desk_1k.gltf",
                   "size": 13510, "md5": "723956efef6da35ad41494efa5c3b820" } ] } ] }
  ```
  A model's files keep the glTF's own relative layout under `models/<id>/` (the `.gltf`, then each `include` key such as `textures/<name>.jpg` and `<id>.bin`). A texture's files are `textures/<id>/<id>_diff_1k.jpg`, `..._nor_gl_1k.jpg`, `..._arm_1k.jpg`.
- Files land in `demo/public/assets/<path>`, served by Vite at `./assets/<path>`.

- [ ] **Step 1: Write the failing tests** in `tests/assets.test.js` (vitest; use `node:fs/promises` `mkdtemp` for `dir`; build file bodies and their MD5 with `node:crypto`):

```js
it('rejects a path that escapes the asset folder', () => {
  expect(validateManifest(manifestWith({ path: '../../src/x.js' }))).toHaveLength(1);
  expect(validateManifest(manifestWith({ path: '/etc/x' }))).toHaveLength(1);
});
it('rejects a URL that is not https on dl.polyhaven.org', () => {
  expect(validateManifest(manifestWith({ url: 'https://example.com/a.jpg' }))).toHaveLength(1);
  expect(validateManifest(manifestWith({ url: 'http://dl.polyhaven.org/a.jpg' }))).toHaveLength(1);
});
it('rejects a bad md5 or size', () => {
  expect(validateManifest(manifestWith({ md5: 'xyz' }))).toHaveLength(1);
  expect(validateManifest(manifestWith({ size: -1 }))).toHaveLength(1);
});
it('throws before fetching or writing when the manifest is invalid', async () => {
  const fetchImpl = vi.fn();
  await expect(syncAssets({ manifest: manifestWith({ path: '../x' }), dir, fetchImpl })).rejects.toThrow(AssetError);
  expect(fetchImpl).not.toHaveBeenCalled();
});
it('downloads a missing file and verifies it', async () => {
  const r = await syncAssets({ manifest, dir, fetchImpl: serving(body) });
  expect(r.downloaded).toEqual(['models/a/a.gltf']);
  expect(await readFile(join(dir, 'models/a/a.gltf'))).toEqual(body);
});
it('makes no network call when every file is present and correct', async () => {
  await syncAssets({ manifest, dir, fetchImpl: serving(body) });
  const offline = vi.fn(() => { throw new Error('offline'); });
  const r = await syncAssets({ manifest, dir, fetchImpl: offline });
  expect(offline).not.toHaveBeenCalled();
  expect(r.skipped).toEqual(['models/a/a.gltf']);
});
it('replaces a truncated file left by an interrupted download', async () => {
  await mkdir(join(dir, 'models/a'), { recursive: true });
  await writeFile(join(dir, 'models/a/a.gltf'), body.subarray(0, 3));
  const r = await syncAssets({ manifest, dir, fetchImpl: serving(body) });
  expect(r.downloaded).toEqual(['models/a/a.gltf']);
});
it('names the file and leaves nothing at its final path when the download does not match', async () => {
  await expect(syncAssets({ manifest, dir, fetchImpl: serving(Buffer.from('wrong')) }))
    .rejects.toMatchObject({ file: 'models/a/a.gltf' });
  await expect(stat(join(dir, 'models/a/a.gltf'))).rejects.toThrow();
});
it('names the file when the request fails', async () => {
  await expect(syncAssets({ manifest, dir, fetchImpl: async () => ({ ok: false, status: 404 }) }))
    .rejects.toMatchObject({ file: 'models/a/a.gltf' });
});
it('keeps demo/ASSETS.md in step with the manifest', async () => {
  const committed = JSON.parse(await readFile('demo/assets.manifest.json', 'utf8'));
  expect(await readFile('demo/ASSETS.md', 'utf8')).toBe(manifestToMarkdown(committed));
  expect(validateManifest(committed)).toEqual([]);
});
it('keeps The Room within its 60 MB budget', async () => {
  const committed = JSON.parse(await readFile('demo/assets.manifest.json', 'utf8'));
  const bytes = committed.assets.flatMap((a) => a.files).reduce((s, f) => s + f.size, 0);
  expect(bytes).toBeLessThanOrEqual(60e6);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/assets.test.js`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `tools/assets/lib.mjs`.** `syncAssets` validates first, checks existing files by size then MD5, downloads to `<final>.part` and renames only after size and MD5 match (delete the `.part` on mismatch). `manifestToMarkdown` emits a heading, one line stating source and licence, and a table of `id`, type, resolution, total size, and a link `https://polyhaven.com/a/<id>`.

- [ ] **Step 4: Read Poly Haven's API terms** (linked from `https://polyhaven.com/license`) before writing `add.mjs`. If they forbid or condition this use, stop and raise it. Otherwise implement `tools/assets/add.mjs <id> [--type model|texture]`: `GET https://api.polyhaven.com/files/<id>` with a `User-Agent` naming the tool, take `gltf['1k'].gltf` plus its `include` map for a model, or `Diffuse`, `nor_gl`, `arm` at `['1k'].jpg` for a texture; each entry gives `url`, `size`, `md5`. Append to the manifest (replace an existing entry with the same id), sort assets by id, rewrite `demo/ASSETS.md`.

- [ ] **Step 5: Implement `tools/assets/fetch.mjs`**: manifest `demo/assets.manifest.json`, dir `demo/public/assets`; print one line per downloaded file and a one-line summary; on `AssetError` print the file and the reason and exit 1.

- [ ] **Step 6: Populate the manifest** with `add.mjs`. Models: `metal_office_desk`, `desk_lamp_arm_01`, `ArmChair_01`, `wooden_bookshelf_worn`, `book_encyclopedia_set_01`, `decorative_book_set_01`, `marble_bust_01`, `brass_vase_01`, `brass_goblets`, `vintage_oil_lamp`, `wall_clock`, `fancy_picture_frame_01`. Textures: `painted_plaster_wall`, `wood_floor_worn`, `cobblestone_01`, and one brick wall texture chosen from the catalogue for the lane. If the total passes 60 MB, drop `decorative_book_set_01` then `fancy_picture_frame_01`.

- [ ] **Step 7: Wire scripts and ignore.** In `package.json`: `"assets": "node tools/assets/fetch.mjs"`, and prefix `dev`, `build:demo` and `test:render` with `node tools/assets/fetch.mjs && `. Add `demo/public/assets/` to `.gitignore`.

- [ ] **Step 8: Run** `npx vitest run tests/assets.test.js` (expected: PASS), then `npm run assets` twice. Expected: first run downloads every file and exits 0; second prints only the summary with zero downloads. Then `npm test`. Expected: PASS (the self-containment test must not trip on the fetched folder). Then `npm run build:demo`. Expected: `dist-demo/assets/models/metal_office_desk/metal_office_desk_1k.gltf` exists.

- [ ] **Step 9: Commit** `Add the pinned asset manifest and fetch script for demo scenes`.

---

### Task 2: Demo asset loader and scene readiness

**Files:**
- Create: `demo/assets.js`
- Modify: `demo/main.js` (around the `activeScene.build(...)` call, line 150), `tests/render/harness.mjs`
- Test: `tests/demoHost.test.js`, `tests/render/scenes.test.mjs` (existing cases must still pass)

**Interfaces:**
- Consumes: manifest shape and the `./assets/<path>` URL layout from Task 1.
- Produces, from `demo/assets.js`:
  - `class AssetMissingError extends Error` with `.id` and `.path`; message is exactly `` `Missing demo asset "${path}". Run \`npm run assets\`.` ``
  - `assetPaths(manifest, id) -> { type, gltf?: string, diff?: string, nor?: string, arm?: string }` (paths relative to the asset base); throws `AssetMissingError` for an id not in the manifest.
  - `createAssetLoader({ manifest, base = './assets/', gltfLoader, textureLoader }) -> { model(id): Promise<THREE.Group>, textureSet(id, { repeat = 1, anisotropy = 8 } = {}): Promise<{ map, normalMap, armMap }> }`. `map` is sRGB; `normalMap` and `armMap` are linear; all three repeat-wrap. A failed load rejects with `AssetMissingError`.
- Produces, host contract: `build()` receives an extra `assets` field (the loader, or `undefined` in Node tests) and may return `ready: Promise<void>`. The host awaits `ready` before `mergeStillShadows` and `mergeStillDepth`, and reads `built.stillMeshes` / `built.depthMeshes` only after it resolves.
- Produces, harness: `openPage(path, query, { ready, beforeLoad })` where `beforeLoad(page)` runs before `page.goto`.

- [ ] **Step 1: Write the failing unit tests** in `tests/demoHost.test.js`:

```js
it('resolves a model and a texture set to asset-relative paths', () => {
  expect(assetPaths(manifest, 'metal_office_desk').gltf).toBe('models/metal_office_desk/metal_office_desk_1k.gltf');
  const t = assetPaths(manifest, 'painted_plaster_wall');
  expect([t.diff, t.nor, t.arm].every((p) => p.startsWith('textures/painted_plaster_wall/'))).toBe(true);
});
it('names the id and the fix for an asset that is not in the manifest', () => {
  expect(() => assetPaths(manifest, 'nope')).toThrow(/Missing demo asset "nope".*npm run assets/);
});
it('rejects with the fix when a file fails to load', async () => {
  const failing = { loadAsync: async () => { throw new Error('404'); } };
  const loader = createAssetLoader({ manifest, gltfLoader: failing, textureLoader: failing });
  await expect(loader.model('metal_office_desk')).rejects.toThrow(/metal_office_desk_1k\.gltf.*npm run assets/);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/demoHost.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement `demo/assets.js`.** Loaders are injected so the module imports no loader at top level in a way Node cannot resolve; `main.js` passes `new GLTFLoader()` and `new THREE.TextureLoader()`.

- [ ] **Step 4: Wire the host.** In `demo/main.js`: import the manifest (`import manifest from './assets.manifest.json'`), create the loader, pass `assets` to `activeScene.build`, then `if (built.ready) { setLoader(60, 'Loading assets…'); await built.ready; }` before the merges. The existing `start().catch` already writes the error message to `#status`.

- [ ] **Step 5: Add `beforeLoad`** to `openPage` in `tests/render/harness.mjs`.

- [ ] **Step 6: Run** `npx vitest run tests/demoHost.test.js` (PASS) and `node --test --test-name-pattern="gallery renders at high with no errors" tests/render/`. Expected: PASS, unchanged behaviour for a scene with no `ready`.

- [ ] **Step 7: Commit** `Add the demo asset loader and wait for scene assets before merging`.

(The missing-asset render test needs a scene that loads assets; it is Step 9 of Task 4.)

---

### Task 3: Per-scene sky, daylight, shadow and tour options

**Files:**
- Create: `demo/host/sceneOptions.js`
- Modify: `demo/main.js` (lines 107–110 quality, 135–137 `createSky`, 216–224 `createDaylight`, 389–395 tour)
- Test: `tests/demoHost.test.js`

**Interfaces:**
- Produces: `resolveSceneOptions(sceneMeta, preset, query) -> { quality, changed, sky, daylight, tourSweep, exposureMeter, volumeEffects }`
  - `quality`, `changed`: `withSettings({ ...preset, ...(sceneMeta.quality || {}) }, query)`, so an explicit `?g.<key>=` wins over the scene.
  - `sky`: `sceneMeta.sky || {}`, spread into `createSky`'s options object (`atmosphere`, `shadowConfig`).
  - `daylight`: `sceneMeta.daylight || {}`, spread into `createDaylight` (`config`, `sunToward`).
  - `tourSweep`: `sceneMeta.tourSweep !== false`.
  - `exposureMeter`: `null` unless `sceneMeta.exposureMeter` is set and `query.get('meter') !== '0'`; otherwise `{ enabled: true, ...(sceneMeta.exposureMeter === true ? {} : sceneMeta.exposureMeter) }`.
  - `volumeEffects`: `sceneMeta.volumeEffects === true`.

- [ ] **Step 1: Write the failing tests:**

```js
const q = (s) => new URLSearchParams(s);
it('gives a scene with no overrides exactly what withSettings gives', () => {
  for (const s of SCENES.filter((x) => !x.quality && !x.sky && !x.daylight)) {
    const o = resolveSceneOptions(s, QUALITY_PRESETS.high, q(''));
    expect(o.quality).toEqual(withSettings(QUALITY_PRESETS.high, q('')).quality);
    expect(o).toMatchObject({ sky: {}, daylight: {}, tourSweep: true, exposureMeter: null, volumeEffects: false });
  }
});
it('applies a scene quality override on every preset', () => {
  for (const name of ['low', 'medium', 'high', 'ultra']) {
    const o = resolveSceneOptions({ quality: { cascades: 1, shadowReach: 14 } }, QUALITY_PRESETS[name], q(''));
    expect(o.quality.cascades).toBe(1);
    expect(o.quality.shadowReach).toBe(14);
  }
});
it('lets an explicit URL setting win over the scene', () => {
  const two = SETTINGS.find((s) => s.key === 'cascades').options.find(([, v]) => v.cascades === 2);
  const o = resolveSceneOptions({ quality: { cascades: 1 } }, QUALITY_PRESETS.high, q(`g.cascades=${optionId(two[0])}`));
  expect(o.quality.cascades).toBe(2);
  expect(o.changed).toContain('cascades');
});
it('turns the meter off with ?meter=0 and on with defaults for true', () => {
  expect(resolveSceneOptions({ exposureMeter: true }, QUALITY_PRESETS.high, q('')).exposureMeter).toEqual({ enabled: true });
  expect(resolveSceneOptions({ exposureMeter: { maxGain: 3 } }, QUALITY_PRESETS.high, q('meter=0')).exposureMeter).toBeNull();
});
```

- [ ] **Step 2: Run** `npx vitest run tests/demoHost.test.js -t "scene"`. Expected: FAIL.
- [ ] **Step 3: Implement `resolveSceneOptions`** and use it in `main.js`: `createSky(scene, renderer, undefined, quality, { context: ctx, model, ...opts.sky })`, `createDaylight({ ..., ...opts.daylight })`, `sweepDaylight: opts.tourSweep`.
- [ ] **Step 4: Run** `npx vitest run tests/demoHost.test.js` (PASS) and `node --test tests/render/scenes.test.mjs` (PASS, all existing cases).
- [ ] **Step 5: Commit** `Let a demo scene carry its own sky, day keys, shadow reach and tour sweep`.

---

### Task 4: The Room scene, registered in place of Cathedral

**Files:**
- Create: `demo/scenes/theRoom.js`, `demo/scenes/theRoomLayout.js`, `tests/render/room.test.mjs`
- Modify: `demo/scenes/index.js`, `demo/main.js` (expose `sceneApi`), `tests/render/harness.mjs`, `tests/lighting.test.js` (registry test, lines 665–698), `tests/render/scenes.test.mjs`, `tests/render/kitfixes.test.mjs`, `tools/reel/shots.mjs`, `README.md`, `CLAUDE.md`
- Delete: `demo/scenes/cathedralWow.js`

**Interfaces:**
- Consumes: `assets` loader and `ready` (Task 2); META fields `quality`, `sky`, `daylight`, `tourSweep` (Task 3). Read `demo/scenes/fogMonolith.js` for the build contract and `demo/scenes/fieldGlb.js` lines 380–405 for how a loaded glTF gets `prepareGLTF` and a `lightsNode`.
- Produces:
  - `THE_ROOM_META` with `id: 'the-room'`, `name: 'The Room'`, `defaultHour: 16.5`, `defaultWeather: 'blue'`, `quality: { cascades: 1, shadowReach: 14 }`, `sky: { atmosphere: { moons: [{ azimuth: 250, elevation: 26, size: 2.6, colour: '#dfe8ff' }] } }`, `daylight: { config: { keys } }` where `keys` is `DAY.keys` with `ROOM_KEY_OVERRIDES` applied by hour, `tourSweep: false`, and `cameras: ROOM_CAMERAS` with keys `threshold`, `shaft`, `desk`, `bounce`, `lamplight` in that order. The tagline ends with `Assets: Poly Haven (CC0)`.
  - `theRoomLayout.js` exports `ROOM`, `ROOM_CAMERAS`, `ROOM_KEY_OVERRIDES` (`{ [hour]: partialKey }`) and `SKY_CUT`. It imports nothing, so the render tests import the camera table from it directly.
  - `buildTheRoomScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights, assets })` returning the standard contract plus `ready` and `api: { setSkyCut(on: boolean): void }`.
  - Host: `window.__directedLighting.sceneApi = built.api || null`.
  - Harness: `linearLuma(v255) -> number` (sRGB decode of one 0–255 luma value) and `regionLinearLuma(page, rect) -> Promise<number>` (mean of per-pixel linearised luma).
  - `SKY_CUT = 0.22` exported from `theRoomLayout.js`.

**Layout (metres; `theRoomLayout.js`).** Starting values; cameras and prop positions are tuned in Task 7, room and openings are fixed here because the sun's path depends on them.

- Interior: x from −2.5 to 2.5, z from −3.5 to 3.5, y from 0 to 3.4. Walls and ceiling 0.4 thick, all casting shadows.
- Window in the west wall (x = −2.5): z from −1.25 to 0.05, sill at y 0.9, head at y 3.0, in a reveal the full wall depth, divided 3 panes wide by 4 high with 0.06 m bars. No glazing.
- Door in the south wall (z = 3.5): centred at x 1.2, 1.0 wide, 2.1 high, a leaf hinged on its east edge standing 35° open inwards.
- Outside: a cobbled ground plane 60 by 60; a facing building 6 m high across the lane at z = 9.5; a garden wall 1.5 m high at x = −9. Nothing west of the window may rise more than 12° above the sill as seen from it, or it blocks the afternoon sun.
- At 16:30 the kit's sun stands at about (−0.92, 0.31, 0.23), so light enters travelling +x and slightly −z, lands on the floor from about x 0.3 eastwards and climbs the east wall around z −1.4 to −1.9.
- Desk near (0.6, 0, −1.6); bust on a stand near (−1.2, 0, −0.9) at head height 1.0 to 1.6, inside the shaft; armchair in the dark south-west; bookshelf on the north wall; brass and the oil lamp on the desk.
- Cameras: `threshold` pos [1.6, 1.6, 8.5] target [0.4, 1.3, 0]; `shaft` pos [1.9, 1.5, 2.6] target [−1.4, 1.2, −1.2]; `desk` pos [1.5, 1.25, −0.5] target [0.5, 0.85, −1.7]; `bounce` pos [−2.0, 1.6, −0.4] target [1.6, 1.5, 2.6]; `lamplight` same as `shaft` with `hour: 21.5`.
- `ROOM_KEY_OVERRIDES`, applied to the `DAY.keys` entry with the same `hour`. Hours 8.0, 12.0, 14.3: `sky` `['#6f9bdc', '#c8dcf4', '#8c8478']`. Hour 16.6: `sky` `['#7e94c4', '#f0cfa8', '#8a7460']`. Hours 0, 4.8, 19.6, 24: `moon` `['#9fb6e8', 0.9]`.

**Materials and lights.**

- One light set for everything: `lights([sky.sun, deskLamp.light, ...pools.dynamic, ...extraLights])`.
- Interior shell and props: `envMap = env`, `envMapIntensity = SKY_CUT`. Exterior (lane, facing building, garden wall): `envMapIntensity = 1`. `api.setSkyCut(on)` sets every interior material's `envMapIntensity` to `SKY_CUT` or `1`.
- Shell surfaces are `MeshStandardNodeMaterial` with the fetched plaster, floor, cobble and brick sets, world-space UVs, each read with `.bias(ctx.mip.bias)`, and `userData.trace = { map, normalMap, roughness }`.
- Props: `prepareGLTF(model, null, { env, lightsNode, context: ctx })`, then set `lightsNode` on each node material as `fieldGlb.js` does. The bust's material is replaced with `createSubsurfaceMaterial` using its own maps. The oil lamp's chimney slot uses `createGlassMaterial`.
- Desk lamp: `createIESSpotLight` with `makeProceduralIESTexture('downlight')`, warm, shadow-casting, aimed at the desk top.
- Oil lamp: one `createLampPools` dynamic source with a flicker in `update`, as Cathedral's braziers did.
- Dust: one `createVolumetricFogVolume` sized to the interior, added to `volumetricScene`.
- A lighting volume zone `{ id: 'room', box: [-2.5, 0, -3.5, 2.5, 3.4, 3.5], fade: 0.6, exposure: 1 }` returned as `volumes`.
- Contact-shadow footprints under the desk, armchair and bust stand, added each frame in `update` through `contactGroup.begin()` / `contactGroup.add(...)` as `fogMonolith.js` does.
- With `assets` undefined (Node): build the shell with flat-colour materials, no props, `ready` already resolved. `depthMeshes` and `volumetricScene` are still non-empty.
- With `assets` given: `ready` resolves after every texture set and model has loaded and been placed, and prop meshes have been pushed onto the same `stillMeshes` and `depthMeshes` arrays that `build()` returned. Any load failure rejects `ready`.

- [ ] **Step 1: Update the registry unit test** (`tests/lighting.test.js`): still `SCENES.length === 5`; `resolveScene('unknown').id === 'the-room'`; `SCENES.map((s) => s.id)` does not contain `'cathedral'`; the loop passes no `assets`. Add `expect(Object.keys(SCENE_MAP['the-room'].cameras)).toEqual(['threshold', 'shaft', 'desk', 'bounce', 'lamplight'])`.
- [ ] **Step 2: Run** `npx vitest run -t "demo showcase registry"`. Expected: FAIL (`the-room` not registered).
- [ ] **Step 3: Implement `theRoomLayout.js` and `theRoomScene`'s shell path** (no assets), register it first in `demo/scenes/index.js`, remove the Cathedral entry and delete `cathedralWow.js`.
- [ ] **Step 4: Run** `npx vitest run -t "demo showcase registry"`. Expected: PASS, including the 16-sampler guard.
- [ ] **Step 5: Implement the asset path** (textures, props, practicals, dust, `api.setSkyCut`) and expose `sceneApi` on `window.__directedLighting`.
- [ ] **Step 6: Add the harness helpers** `linearLuma` and `regionLinearLuma`.
- [ ] **Step 7: Write `tests/render/room.test.mjs`.** Every test opens `scene=the-room&still=1&fsr=0&meter=0` unless stated, settles 60 frames, and selects a camera from `ROOM_CAMERAS` (imported from `demo/scenes/theRoomLayout.js`) by setting `camera.position`, `controls.target` and, when the camera has an `hour`, `daylight.setHour` in the page. Region rectangles are constants at the top of the file, filled in by measurement in Step 8.

```js
for (const preset of ['low', 'medium', 'high', 'ultra']) {
  test(`the room renders at ${preset} with no errors and within the sampler budget`, async () => {
    assert.deepEqual(problems(), []);
    const report = await page.evaluate(() => window.__directedLighting.inspectMaterials());
    assert.equal(report.ok, true);
    // One sampler is kept for the probe grid, which inspectMaterials may not count yet.
    assert.ok(report.maxEstimated <= 15, `worst material binds ${report.maxEstimated} samplers`);
  });
}
test('contrast: the sun patch is at least 4x the shadowed wall (linear), on shaft at high', async () => {
  assert.ok(await regionLinearLuma(page, R.sunPatch) >= 4 * await regionLinearLuma(page, R.shadowWall));
});
for (const cam of ['bounce', 'threshold']) {
  test(`sky light does not leak: the cut darkens the interior on ${cam}`, async () => {
    // read R.interior[cam]; sceneApi.setSkyCut(false); render 10 frames; read again
    assert.ok(off > on * SKY_CUT_MIN_RATIO, `cut off ${off}, on ${on}`);
  });
}
test('day to night: lamplight is not black and the desk outshines the window', async () => {
  assert.ok(await regionLinearLuma(page, R.frame) > LAMPLIGHT_FLOOR);
  assert.ok(await regionLinearLuma(page, R.deskTop) > await regionLinearLuma(page, R.window));
});
test('mullions on low: luminance across the sun patch alternates lit and shadowed', async () => {
  // readLuma along R.patchLine at quality=low; count transitions across the midpoint between min and max
  assert.ok(transitions >= 4, `only ${transitions} lit/shadow transitions`);
});
```

- [ ] **Step 8: Measure and fix the constants.** Run `node --test tests/render/room.test.mjs` with `SMOKE_HEADED=1`, set each rectangle so it sits wholly inside the named surface, and set `SKY_CUT_MIN_RATIO` and `LAMPLIGHT_FLOOR` to half the measured margin. If the 4x contrast assertion fails, fix the lighting, not the number.
- [ ] **Step 9: Add the missing-asset test** (Review Focus 1):

```js
test('a missing asset fails loudly with the fix', async () => {
  await assert.rejects(
    openPage('/', 'scene=the-room', { beforeLoad: (page) => page.route('**/assets/models/**', (r) => r.abort()) }),
    /Missing demo asset .*npm run assets/,
  );
});
```

- [ ] **Step 10: Re-point the other tests.**
  - `tests/render/scenes.test.mjs`: replace `['cathedral', 'high']` with `['the-room', 'high']`, and the Cathedral god-ray case with `['the-room', 'high', 'g.godrays=shadow-map-raymarched']`.
  - `tests/render/kitfixes.test.mjs`: the three god-ray tests use `scene=the-room`. The "falls back under a cascaded sun" test adds `g.cascades=two-cascades`. Keep the existing ratio bounds (0.5–1.5, 0.97–1.03). If a bound fails, stop and investigate before changing it, and record the reason in the test.
  - `tools/reel/shots.mjs`: the four `scene: 'cathedral'` entries become `scene: 'the-room'`; any Cathedral camera key maps `nave` and `sunbeams` to `shaft`, `altar` to `desk`, `oculus` to `bounce`.
- [ ] **Step 11: Update docs.** `README.md`: the demo line and a short "Demo assets" note (Poly Haven, CC0, `npm run assets`, link to `demo/ASSETS.md`). `CLAUDE.md`: add `npm run assets` to Commands; the registry-test note (first id `the-room`); replace "All demo textures and geometry are procedural… there are no asset files" with the manifest and fetch description; note the new optional scene fields (`ready`, `api`, and META `quality`, `sky`, `daylight`, `tourSweep`).
- [ ] **Step 12: Run** `npm test` then `npm run test:render`. Expected: PASS.
- [ ] **Step 13: Commit** `Add The Room and retire Cathedral`.

---

### Task 5: Bounce — probe grid, local reflection probe, re-bake on hour change

**Files:**
- Create: `demo/host/bounce.js`
- Modify: `demo/scenes/theRoom.js`, `demo/main.js` (after `await built.ready`; frame loop; the `__directedLighting` object), `tests/render/room.test.mjs`
- Test: `tests/demoHost.test.js`

**Interfaces:**
- Consumes: `createProbeGrid`, `createProbeManager` (`reset()`, `step(n)`, `bakeAll(n)`, `done`), `createReflectionProbe`, `createReflectionProbeManager` (`captureAll(renderer, scene, opts)`, `bindObject(object, { fallbackEnv })`) from `src/index.js`.
- Produces, scene contract (all optional):
  - `probeGrid`: one grid, already added to the scene and to the scene's light set.
  - `reflectionProbes: [{ probe, objects: Object3D[] }]`.
  - `bakeHidden: () => Object3D[]` (hidden during bakes and captures).
- Produces: `createBounceScheduler({ bake, capture, threshold = 0.25, settle = 0.4, minInterval = 2, batch = 12 }) -> { update(seconds, hour), force(hour), get baking(), get bakes(), get bakedHour() }`, where `bake` is `{ reset(), step(n) -> boolean, done }` and `capture` is `() => void`.
  - Hour distance is circular over 24.
  - A bake starts when the hour is at least `threshold` from `bakedHour` and either the hour has not changed for `settle` seconds, or `minInterval` seconds have passed since the last bake finished.
  - While baking, `update` calls `bake.step(batch)` once per call and nothing else; a bake in progress is never restarted. When `bake.done`, it calls `capture()`, records the hour the bake started at as `bakedHour`, and increments `bakes`.
  - `force(hour)` runs a whole bake and capture synchronously.
- Produces, host: `window.__directedLighting.bounce` (the scheduler, or `null`). `?bounce=0` skips creation, baking and binding entirely.

**The Room.** `createProbeGrid({ size: [4.6, 3.0, 6.6], resolution: [6, 4, 8], center: [0, 1.7, 0], context: ctx })`; set `grid.userData.probeTint` to the scene's own `uniform(new THREE.Color(1, 1, 1))`; add the grid to the scene and to the light set. One `createReflectionProbe({ id: 'room', position: [0, 1.6, 0], boxMin: [-2.5, 0, -3.5], boxMax: [2.5, 3.4, 3.5], size: 128, near: 0.05, far: 60, pmrem: true })` with `objects` = the brass props and the oil lamp. Those objects' materials keep `envMapIntensity = 1` and are left out of `setSkyCut`. The grid is **not** passed to `createDaylight({ probes })`.

- [ ] **Step 1: Write the failing scheduler tests.** `fakeBake(steps)` returns `{ reset: vi.fn(() => { left = steps; }), step: vi.fn(() => { left -= 1; return true; }), get done() { return left <= 0; } }`; `make()` returns `{ s, bake, capture }` with `capture = vi.fn()`, `fakeBake(3)` and the default options; `run(s, seconds, hourAt)` calls `s.update(0.1, hourAt(i))` for each 0.1 s step.

```js
it('force bakes and captures synchronously', () => {
  const { s, capture } = make();
  s.force(16.5);
  expect([s.bakes, s.baking, s.bakedHour]).toEqual([1, false, 16.5]);
  expect(capture).toHaveBeenCalledTimes(1);
});
it('does nothing while the hour stays within the threshold', () => {
  const { s } = make(); s.force(16.5);
  run(s, 10, () => 16.6);
  expect(s.bakes).toBe(1);
});
it('re-bakes once the hour has moved and settled', () => {
  const { s, capture } = make(); s.force(16.5);
  run(s, 0.3, () => 21.5);
  expect(s.baking).toBe(false);          // not settled for 0.4 s yet
  run(s, 1, () => 21.5);
  expect([s.bakes, s.bakedHour, s.baking]).toEqual([2, 21.5, false]);
  expect(capture).toHaveBeenCalledTimes(2);
});
it('never restarts a bake in progress', () => {
  const { s, bake } = make(); s.force(16.5); bake.reset.mockClear();
  run(s, 0.5, () => 21.5);               // settled, bake started
  expect(s.baking).toBe(true);
  s.update(0.1, 3); s.update(0.1, 9);    // hour jumps mid-bake
  expect(bake.reset).toHaveBeenCalledTimes(1);
});
it('rate-limits while the hour keeps changing', () => {
  const { s } = make(); s.force(0);
  run(s, 10, (i) => (i * 0.05) % 24);    // never settles
  expect(s.bakes - 1).toBeGreaterThanOrEqual(2);
  expect(s.bakes - 1).toBeLessThanOrEqual(5); // 10 s / minInterval 2 s
});
it('treats 23.9 and 0.1 as 0.2 apart', () => {
  const { s } = make(); s.force(23.9);
  run(s, 10, () => 0.1);
  expect(s.bakes).toBe(1);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/demoHost.test.js -t "bake"`. Expected: FAIL.
- [ ] **Step 3: Implement `createBounceScheduler`.**
- [ ] **Step 4: Add the grid and probe to The Room** and update the registry unit test to expect `built.probeGrid` and `built.reflectionProbes.length === 1` for `the-room`.
- [ ] **Step 5: Wire the host.** After `await built.ready` and the merges, when `built.probeGrid` exists and `query.get('bounce') !== '0'`: create the probe manager (`getHidden: built.bakeHidden`), the reflection-probe manager, the scheduler with `bake` = the manager and `capture` = `captureAll` followed by `bindObject` for each named object (`fallbackEnv: env`). Call `scheduler.force(daylight.hour)` once `createDaylight` exists and before the first frame, with the loader reading "Baking bounce…". In the frame loop call `scheduler.update(frameMs / 1000, daylight.hour)` (wall-clock seconds, so it also runs under `?still=1`), skipped while path tracing.
- [ ] **Step 6: Add render tests** to `room.test.mjs`:

```js
test('bounce: the shadowed wall is brighter with the probe grid than without, on bounce at high', async () => {
  // page A default, page B with &bounce=0; same R.shadowWallFromBounce
  assert.ok(withBounce > withoutBounce * BOUNCE_MIN_RATIO);
});
test('bounce follows the hour', async () => {
  // shaft camera at the default hour; daylight.setHour(21.5);
  // wait until bounce.bakes >= 2 && !bounce.baking (poll with renderFrames, 600-frame limit)
  assert.ok(await regionLinearLuma(page, R.ceilingOverPatch) < await regionLinearLuma(page, R.ceilingOverLamp));
});
test('lamp bounce is present at night', async () => {
  // lamplight camera, default vs &bounce=0; R.shadowWall
  assert.ok(withBounce > withoutBounce * NIGHT_BOUNCE_MIN_RATIO);
});
test('re-baking does not hitch', async () => {
  // record frame intervals in-page across a setHour(21.5) re-bake; no interval over REBAKE_FRAME_LIMIT_MS
});
```

- [ ] **Step 7: Measure and fix** `BOUNCE_MIN_RATIO`, `NIGHT_BOUNCE_MIN_RATIO`, `REBAKE_FRAME_LIMIT_MS` and the two ceiling rectangles. If "lamp bounce is present at night" shows no difference, the grid is being tinted by the hour; check it is not in `createDaylight`'s `probes` and that its tint uniform is the scene's own. Lower `batch` if the hitch test fails.
- [ ] **Step 8: Run** `npm test` and `node --test tests/render/room.test.mjs tests/render/scenes.test.mjs`. Expected: PASS.
- [ ] **Step 9: Commit** `Bake The Room's bounce and reflections and re-bake when the hour moves`.

---

### Task 6: Frame-metered exposure and volume effects

**Files:**
- Create: `demo/host/volumes.js`
- Modify: `demo/main.js` (`createPost` options at line 185; `onSelectCamera` at line 551; the auto-exposure block at lines 633–644; the auto-exposure UI handler), `demo/scenes/theRoom.js` (META), `tests/render/room.test.mjs`
- Test: `tests/demoHost.test.js`

**Interfaces:**
- Consumes: `opts.exposureMeter`, `opts.volumeEffects` (Task 3); `post.exposureMeter` (`supported`, `enabled`, `setEnabled(on)`, `step(dt)`, `notifyCut()`, `readbackAsync() -> { gain, targetGain, meanLuma, frame }`); `daylight.setAdaptation(gain)`. `src/rig.js` lines 1152–1193 are the reference.
- Produces: `applyVolumeSample(sample, { sky, ctx, baseFogScale = 1 }) -> void`: sets `sky.uniforms.fogScale.value = baseFogScale * (sample.fogDensityScale ?? 1)`; when the sample's `indirectTint` is not `'#ffffff'` or `indirectIntensity` is not 1, sets `ctx.probeTint.value` to the tint times the intensity. It never reads `ambientScale` or `envIntensity`.
- The Room META gains `exposureMeter: { minGain: 0.35, maxGain: 3.0 }` and `volumeEffects: true`; its zone gains `fogDensityScale: 0.2`.

- [ ] **Step 1: Write the failing tests:**

```js
it('scales fog from the scene base and leaves the tint alone for a neutral sample', () => {
  const sky = { uniforms: { fogScale: { value: 1 } } }, ctx = createLightingContext();
  const before = ctx.probeTint.value.clone();
  applyVolumeSample({ fogDensityScale: 0.2, indirectTint: '#ffffff', indirectIntensity: 1 }, { sky, ctx, baseFogScale: 2 });
  expect(sky.uniforms.fogScale.value).toBeCloseTo(0.4);
  expect(ctx.probeTint.value.equals(before)).toBe(true);
});
it('applies an indirect tint and intensity', () => {
  applyVolumeSample({ indirectTint: '#ff8000', indirectIntensity: 0.5 }, { sky, ctx });
  expect(ctx.probeTint.value.r).toBeCloseTo(0.5);
});
```

- [ ] **Step 2: Run**, expected FAIL. **Step 3: Implement `applyVolumeSample`**; call it in the frame loop only when `opts.volumeEffects`, with `baseFogScale = activeScene.defaultFogScale ?? 1`.
- [ ] **Step 4: Wire the meter.** Pass `exposureMeter: opts.exposureMeter` to `createPost`. In the frame loop, when `post.exposureMeter` is enabled and supported: `post.exposureMeter.step(frameMs / 1000)` and `daylight.setAdaptation(zoneSample.exposure)`; otherwise the existing sky-estimate branch runs unchanged. In `onSelectCamera` call `post.exposureMeter.notifyCut()` when it is enabled. The auto-exposure UI control switches `post.exposureMeter.setEnabled` for a scene that asked for the meter, and the control shows on by default there.
- [ ] **Step 5: Add the render test** (no `still=1`, no `meter=0`):

```js
test('exposure adapts: darker outside, brighter inside', async () => {
  const { page } = await openPage('/', 'scene=the-room&quality=high&fsr=0');
  // select threshold through ui (a cut), render 90 frames, read gain; select bounce, render 90 frames, read gain
  assert.ok(threshold.frame > 10, 'the GPU meter did not run');
  assert.ok(threshold.gain < bounce.gain, `threshold ${threshold.gain}, bounce ${bounce.gain}`);
  assert.ok(threshold.gain >= 0.34 && bounce.gain <= 3.01);
});
```

- [ ] **Step 6: Run** `npm test`, then `npm run test:render`. Expected: PASS, including every existing scene case (their exposure path is unchanged).
- [ ] **Step 7: Commit** `Meter The Room's exposure from the frame and apply its volume`.

---

### Task 7: Look pass, capture tool and review

**Files:**
- Create: `tools/capture-scene.mjs`
- Modify: `demo/scenes/theRoomLayout.js`, `demo/scenes/theRoom.js` (tuning only), `tests/render/room.test.mjs` (rectangles, if cameras move)

**Interfaces:**
- Produces: `node tools/capture-scene.mjs <sceneId> <outDir> [--presets high,low] [--hours 16.5,21.5]`. It starts the render harness (`startHarness`, `openPage`), hides the UI with the rule `tools/reel/lib.mjs` uses (`body > *:not(#viewport):not(canvas) { display: none !important; }`), captures each camera at 1280×720 as `<sceneId>__<preset>__<camera>.jpg`, and tiles one `sheet-<sceneId>-<preset>.jpg` per preset with `ffmpeg`.

- [ ] **Step 1: Implement `tools/capture-scene.mjs`** and run `node tools/capture-scene.mjs the-room <outDir> --presets low,medium,high,ultra`.
- [ ] **Step 2: Tune against the spec's lighting design**, looking at the sheets after each change:
  - `shaft`: patterned patch on the floor climbing the desk; visible dust shaft; bust lit from the side with a soft terminator; dark foreground, bright patch, dark mid-room, bright door blade.
  - `threshold`: lane bright but holding texture; interior dark, shaft visible inside.
  - `desk`: window reflected in brass; lamp pool reads by day as a faint warm spot.
  - `bounce`: no direct light in frame; ceiling and shadowed wall carry a warm gradient.
  - `lamplight`: lamp is the key; cool moonlight through the window; oil lamp flicker.
  - No emitter clips to a flat white shape in any frame. Check with `&overlay=clipping`.
  - Decide by looking whether the dust shaft uses `g.godrays=shadow-map-raymarched` or the fog volume alone at the default preset, and set The Room's META `quality.godrays` accordingly.
- [ ] **Step 3: Check cost.** On each preset read `window.__directedLighting.audit()` for triangles and draw calls. If Medium cannot hold its frame time on this machine, replace the heaviest prop and re-run Task 1's budget test.
- [ ] **Step 4: Re-measure** any rectangle a camera move invalidated, then run `npm test` and `npm run test:render`. Expected: PASS.
- [ ] **Step 5: Commit** `Tune The Room and add the scene capture tool`.
- [ ] **Step 6: Hand the contact sheets to Jacek for review** with the full paths, and stop. The scene is not done until the frames are accepted.
