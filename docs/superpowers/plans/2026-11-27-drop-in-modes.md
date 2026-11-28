# Drop-in Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `createDirectedLighting` safe to drop into any Three.js r187 WebGPU game (coexist by default), let a game hand its lighting over in steps or all at once (`overhaul`), and let an AI agent verify the integration with `rig.check()`.

**Architecture:** Every write the rig makes to something the game owns goes through a ledger (`src/ledger.js`) so it can be reverted (before/after toggle) and reapplied. Coexist behaviour lives in `src/rig.js`; take-over steps (`adoptLights`, `adoptMaterials`, levels and actors) are rig methods backed by small focused modules; `overhaul` only calls those steps. `rig.check()` (`src/check.js`) reads rig state and returns pass/warn/fail items with fixes.

**Tech Stack:** Three.js r187 (`three/webgpu`, `three/tsl`), Vitest (unit, no GPU), `node:test` + `playwright-core` + Vite (render tests in Chrome with WebGPU).

**Spec:** `docs/superpowers/specs/2026-11-27-drop-in-modes-design.md`

## Global Constraints

- Three.js `0.187.x`, imports only from `three/webgpu`, `three/tsl`, `three/addons/...`.
- At most 16 samplers per shader stage on every material the kit creates or modifies.
- No build step and no `prepare` script; `npm install github:idnn-productions/directed-lighting#<tag>` must work.
- The host keeps control of its camera, animation loop and objects. Coexist never removes or replaces game objects; every write to a game-owned object or setting goes through the ledger.
- Every new public export goes in `src/index.js` and `types/index.d.ts`.
- Code style per `AGENTS.md`: two-space indent, single quotes, semicolons, explicit `.js` extensions, `create*` factories, UPPERCASE default tables.
- Every thrown error and `console.warn` from new code names the problem, the likely cause, and the exact fix.
- Option names (the user's "flags"): `sun: 'drive' | 'add' | 'none'` (default `'drive'`), `post: 'kit' | 'node' | 'none'` (default `'kit'`), `overhaul: false | true | { actors, animations }`, `worldScale` (default `1`), `pools: { point, spot, spotShadows }`, `environment: 'sky' | Texture` (default `'sky'`), `autoShadows` (default `true`), `fillScale` (default `0.35`), `debug` (default `false`).

## Review Focus

1. **Scene empty at creation.** Games often create the rig before loading levels. Auto-shadows, sun detection, and overhaul must pick up content added later, not only what existed at `createDirectedLighting` time. (Tests in Tasks 4, 5, 11.)
2. **Toggling twice.** `setEnabled(false)` then `setEnabled(true)` must return to exactly the kit look, and doing it repeatedly must not drift values (fill light dimmed twice, exposure compounded). (Test in Task 8.)
3. **Game writes after adoption.** A game that sets `light.intensity` every frame after `adoptLights`, or only once before it, must see that value reach the pool both ways. (Test in Task 9.)
4. **Multi-material meshes.** `mesh.material` arrays must be handled per slot by `adoptMaterials`, auto-shadows, and `check()`'s sampler item, never just `material[0]`. (Tests in Tasks 4, 10.)
5. **Game already set `scene.environment` or fog.** The kit must leave them in place and `check()` must report that it did, not fail. (Test in Task 4.)

---

## File Structure

| File | Responsibility |
|---|---|
| `src/ledger.js` (new) | Records original values of game-owned properties; `revert()` and `reapply()`. |
| `src/sky.js` (modify) | `setRadius`, `worldScale`, optional existing `sun`, `setExposureScale`. |
| `src/starfield.js` (modify) | `setScale` so stars follow the dome radius. |
| `src/levels.js` (new) | `addLevel`/`removeLevel`/`addActor`/`removeActor` bookkeeping on top of `shadows.js`. |
| `src/adopt.js` (new) | `adoptLights` (live-tracked pool sources) and `adoptMaterials` (per-slot upgrades). |
| `src/post.js` (modify) | `createPostNode` for `post: 'node'`. |
| `src/daylight.js` (modify) | `exposureTarget` option so exposure can go somewhere other than the renderer. |
| `src/check.js` (new) | `runChecks(rig)` returning the check report. |
| `src/rig.js` (modify) | Options, coexist behaviour, toggle, overhaul, debug global. `prepareGLTF` stops registering static meshes and setting `lightsNode`. |
| `bin/directed-lighting.mjs` (modify) | `check` runs `rig.check()` on any page exposing the debug global. |
| `tests/helpers/rig.js` (new) | `makeTestRig(options)` with a stub renderer and injected environment. |
| `tests/dropin.test.js` (new) | Unit tests for all new rig behaviour. |
| `tests/render/harness.mjs` (new) | Shared Vite + Chrome + frame/luma helpers, extracted from `scenes.test.mjs`. |
| `tests/render/dropin.test.mjs` (new), `demo/dropin.html`, `demo/dropin.js` (new) | Plain game scene driven only through public exports. |
| `INTEGRATION.md`, `llms.txt` (new) | Agent guide shipped in the package. |

---

### Task 1: Ledger, injectable environment, and the unit-test rig

**Files:**
- Create: `src/ledger.js`, `tests/helpers/rig.js`, `tests/dropin.test.js`
- Modify: `src/rig.js` (environment option), `src/index.js`, `types/index.d.ts`

**Interfaces:**
- Produces: `createLedger(): { set(target, key, value): void, add({ apply(): void, revert(): void }): void, revert(): void, reapply(): void, has(target, key): boolean, original(target, key): any }`
- Produces: `createDirectedLighting(..., { environment: 'sky' | THREE.Texture })`. With a texture, `rig.env` is that texture and `sky.environment()` is replaced to return it (daylight and weather refreshes become no-ops).
- Produces: `makeTestRig(options = {}) => { rig, renderer, scene, camera }` (stub renderer object with every method the rig touches; `environment` defaults to a 1×1 `DataTexture`; `query: null`). Test-only options it consumes: `scene` (use this scene), `far` (camera far, default 2000), `rendererToneMapping`, `rendererExposure`. Every other option passes straight to `createDirectedLighting`. Later tasks extend the stub when the rig touches a new renderer method; they never add options to the rig for tests' sake.

- [ ] **Step 1: Write the failing tests** in `tests/dropin.test.js`

```js
describe('ledger', () => {
  it('records the original once and reverts and reapplies it', () => {
    const l = createLedger(), o = { a: 1 };
    l.set(o, 'a', 2); l.set(o, 'a', 3);
    expect(o.a).toBe(3); expect(l.original(o, 'a')).toBe(1);
    l.revert(); expect(o.a).toBe(1);
    l.reapply(); expect(o.a).toBe(3);
  });
  it('runs custom entries in both directions', () => {
    const l = createLedger(), calls = [];
    l.add({ apply: () => calls.push('apply'), revert: () => calls.push('revert') });
    l.revert(); l.reapply();
    expect(calls).toEqual(['apply', 'revert', 'apply']);
  });
});
describe('test rig', () => {
  it('builds a full rig in Node with an injected environment', () => {
    const { rig } = makeTestRig();
    rig.update(1 / 60);
    expect(rig.env.isTexture).toBe(true);
    expect(rig.sky.environment(true)).toBe(rig.env);
  });
});
```

`add()` calls `apply()` immediately. `set()` on a key already recorded keeps the first original and writes the new value.

- [ ] **Step 2: Run** `npx vitest run tests/dropin.test.js` — Expected: FAIL (`createLedger` not exported; PMREM "called before the backend is initialized").
- [ ] **Step 3: Implement** `createLedger` in `src/ledger.js` (store originals in a `Map` keyed by target, then key), the `environment` option in `src/rig.js` (skip `sky.environment()` capture when a texture is given), and `makeTestRig` in `tests/helpers/rig.js`. Export `createLedger` from `src/index.js`; add types.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: add ledger and injectable environment for drop-in rig`

---

### Task 2: Sky fits the camera

**Files:**
- Modify: `src/sky.js`, `src/starfield.js`, `src/rig.js`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Produces: `sky.setRadius(r: number): void` — scales the dome (`dome.scale.setScalar(r / A.dome)`), the starfield (`starfield.setScale(r / A.dome)`), and the PMREM capture far plane (`r * 1.2`). `sky.radius` getter.
- Produces: `starfield.setScale(k: number): void` — multiplies star positions and sprite size by `k` through a uniform, so stars keep their on-screen size.
- Produces: rig computes `radius = Math.min(ATMOSPHERE.dome * worldScale, 0.9 * camera.far)` at creation and in `update()` whenever `camera.far` changed.

- [ ] **Step 1: Write the failing tests**

```js
it('fits the sky inside a near camera far plane', () => {
  const { rig, camera } = makeTestRig({ far: 1000 });
  expect(rig.sky.radius).toBeCloseTo(900);
  expect(rig.sky.dome.scale.x).toBeCloseTo(900 / 5000);
});
it('follows camera.far changes on the next update', () => {
  const { rig, camera } = makeTestRig({ far: 1000 });
  camera.far = 20000; camera.updateProjectionMatrix(); rig.update(1 / 60);
  expect(rig.sky.radius).toBe(5000);
});
```

`makeTestRig` gains a `far` option for the camera (default 2000).

- [ ] **Step 2: Run** `npx vitest run tests/dropin.test.js` — Expected: FAIL (`sky.radius` undefined).
- [ ] **Step 3: Implement** `setRadius`, `radius`, `starfield.setScale`, and the rig's radius tracking.
- [ ] **Step 4: Run** `npm test` — Expected: all pass (existing sky tests unchanged: default radius is 5000).
- [ ] **Step 5: Commit** `fix: size sky dome and starfield from camera.far`

---

### Task 3: World scale

**Files:**
- Modify: `src/sky.js` (`createSky` option `worldScale`), `src/shadows.js` (`createContactShadows` config), `src/rig.js`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Produces: `createSky(..., { worldScale = 1 })` multiplies shadow `reach`, shadow camera `far` (420), `shadowSplit`, `shadowFar`, CSM `lightMargin`, dust `box`/`height`/`size`, and divides fog `density` and `falloff`.
- Produces: rig passes `worldScale` to `createSky`, `createDust`, and `createContactShadows` (`lift`, `fadeHeight` multiplied).

- [ ] **Step 1: Write the failing test**

```js
it('scales shadows, fog and contact shadows with worldScale', () => {
  const { rig } = makeTestRig({ worldScale: 100 });
  const base = makeTestRig().rig;
  expect(rig.sky.sun.shadow.camera.far).toBeCloseTo(base.sky.sun.shadow.camera.far * 100);
  expect(rig.sky.uniforms.density.value).toBeCloseTo(base.sky.uniforms.density.value / 100);
  expect(rig.contact.config.fadeHeight).toBeCloseTo(base.contact.config.fadeHeight * 100);
});
```

`createContactShadows` returns its merged `config`.

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: add worldScale for non-metre scenes`

---

### Task 4: Coexist core — environment, the game's lights, auto-shadows

**Files:**
- Modify: `src/rig.js` (`createDirectedLighting`, `prepareGLTF`)
- Test: `tests/dropin.test.js`; update the existing `prepareGLTF` test in `tests/lighting.test.js` (it asserts `staticMeshes`; keep that field, it now means "opaque meshes found", not "registered")

**Interfaces:**
- Consumes: `createLedger` (Task 1).
- Produces: rig fields `rig.ledger`, `rig.owned: Set<Object3D>` (every object the rig added, collected by diffing the scene graph before and after construction and after each later kit addition).
- Produces: `scene.environment` set through the ledger to `rig.env` unless already non-null; `scene.fogNode` likewise. `rig.respected: { environment: boolean, fog: boolean }` records which were left alone.
- Produces: `autoShadows`: on the first `update()` and every 60th after, every mesh not in `rig.owned` and not yet seen gets `castShadow`/`receiveShadow = true` through the ledger, per material slot, skipping meshes where every slot is `transparent`.
- Produces: `prepareGLTF` no longer sets `lightsNode` and no longer calls `registerStatic`; the rig's `prepareGLTF` wrapper no longer passes `lights([sky.sun])`. Its only caller outside the rig, `demo/scenes/fieldGlb.js`, is checked: if it relied on static registration, it calls `rig.registerStatic` (Task 6 turns that into `addLevel`).

- [ ] **Step 1: Write the failing tests**

```js
it('sets scene.environment and keeps it for meshes added later', () => {
  const { rig, scene } = makeTestRig();
  expect(scene.environment).toBe(rig.env);
});
it('leaves a game environment and fog in place', () => {
  const scene = new THREE.Scene(), own = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  scene.environment = own; scene.fogNode = float(0.5);
  const { rig } = makeTestRig({ scene });
  expect(scene.environment).toBe(own);
  expect(rig.respected).toEqual({ environment: true, fog: true });
});
it('never hides the game\'s own lights from its materials', () => {
  const { rig, scene } = makeTestRig();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
  scene.add(mesh); rig.prepareGLTF(mesh);
  expect(mesh.material.lightsNode).toBeFalsy();
});
it('gives shadows to meshes added after creation, per slot, skipping transparent and kit-owned', () => {
  const { rig, scene } = makeTestRig();
  const multi = new THREE.Mesh(new THREE.BoxGeometry(), [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial({ transparent: true })]);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ transparent: true }));
  scene.add(multi, glass);
  for (let i = 0; i < 61; i++) rig.update(1 / 60);
  expect(multi.castShadow).toBe(true);
  expect(glass.castShadow).toBe(false);
  expect(rig.sky.dome.castShadow).toBe(false);
});
it('does not merge anything into static shadow proxies without addLevel', () => {
  const { rig, scene } = makeTestRig();
  const crate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  scene.add(crate); rig.prepareGLTF(crate); rig.update(1 / 60);
  expect(crate.userData.mergedShadow).toBeFalsy();
});
```

- [ ] **Step 2: Run** — Expected: FAIL on each.
- [ ] **Step 3: Implement** in `src/rig.js`.
- [ ] **Step 4: Run** `npm test` — Expected: all pass, including the updated `prepareGLTF` test.
- [ ] **Step 5: Commit** `fix: coexist keeps game lights, sets environment, adds shadows without merging`

---

### Task 5: The `sun` option

**Files:**
- Modify: `src/sky.js` (`createSky` option `sun`), `src/rig.js`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Produces: `createSky(..., { sun = null })`: `null` creates the kit's `DirectionalLight` as today; a `DirectionalLight` is used instead (the sky configures its shadow map size, camera bounds, bias, CSM, and drives it through `setLight`); `false` creates a light that is never added to the scene and has `castShadow = false`. Every property written on a passed-in light goes through a `ledger` passed in the same options bag.
- Produces: rig `sun` option:
  - `'drive'`: pick the game's brightest `DirectionalLight` with `castShadow`, else brightest overall, else add the kit's. Multiply each `AmbientLight` and `HemisphereLight` intensity by `fillScale` (0.35) through the ledger. If the scene has no directional light at creation, re-detect on each auto-shadow scan; on finding one, switch `sky.sun` to it once (one shader recompile; warn naming it).
  - `'add'`: today's behaviour.
  - `'none'`: `createSky(..., { sun: false })`; `daylight` still drives sky colours.
- Produces: `rig.sunSource: 'game' | 'kit' | 'none'`, `rig.otherSuns: DirectionalLight[]`.

- [ ] **Step 1: Write the failing tests**

```js
it('drives the game\'s sun instead of adding a second one', () => {
  const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2);
  gameSun.castShadow = true; const fill = new THREE.HemisphereLight('#fff', '#000', 1);
  scene.add(gameSun, fill);
  const { rig } = makeTestRig({ scene, sun: 'drive' });
  expect(rig.sky.sun).toBe(gameSun);
  expect(rig.sunSource).toBe('game');
  expect(scene.children.filter((o) => o.isDirectionalLight)).toHaveLength(1);
  expect(fill.intensity).toBeCloseTo(0.35);
});
it('adds its own sun and leaves the game\'s lights alone with sun: add', () => {
  const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2);
  scene.add(gameSun);
  const { rig } = makeTestRig({ scene, sun: 'add' });
  expect(rig.sky.sun).not.toBe(gameSun);
  expect(gameSun.intensity).toBe(2);
  expect(rig.otherSuns).toEqual([gameSun]);
});
it('adds no sun with sun: none', () => {
  const { rig, scene } = makeTestRig({ sun: 'none' });
  expect(scene.children.some((o) => o.isDirectionalLight)).toBe(false);
  expect(rig.sunSource).toBe('none');
});
it('adopts a game sun that appears after creation', () => {
  const { rig, scene } = makeTestRig({ sun: 'drive' });
  const late = new THREE.DirectionalLight('#fff', 3); scene.add(late);
  for (let i = 0; i < 61; i++) rig.update(1 / 60);
  expect(rig.sky.sun).toBe(late);
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: sun option (drive, add, none)`

---

### Task 6: Levels and actors

**Files:**
- Create: `src/levels.js`
- Modify: `src/rig.js` (methods; remove `registerStatic` or keep it as an alias of `addLevel` that warns once)
- Test: `tests/dropin.test.js`

**Interfaces:**
- Consumes: `mergeStillShadows`, `mergeStillDepth`, `createContactShadows` group API (`shadows.js`).
- Produces: `createLevels({ scene, sun, occlusionScene, quality, contact }) => { addLevel(root): void, removeLevel(root): void, addActor(object): void, removeActor(object): void, levels: Object3D[], actors: Object3D[], update(): void }`. One set of shadow and depth proxies per level. `removeLevel` removes and disposes that level's proxies and restores `castShadow` and deletes `userData.mergedShadow` on its meshes. `addActor` on an object already merged into a level removes it from that level's merge (rebuilds that level's proxies). `update()` adds one contact-shadow footprint per actor from its world bounding box (radius = max of x/z half-extent, ground = box min y).
- Produces: `rig.addLevel`, `rig.removeLevel`, `rig.addActor`, `rig.removeActor`, `rig.levels`, `rig.actors`.

- [ ] **Step 1: Write the failing tests**

```js
it('merges a level and unloads it with no stale proxies', () => {
  const { rig, scene } = makeTestRig();
  const room = new THREE.Group(); room.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
  scene.add(room);
  const proxiesBefore = countShadowProxies(scene);
  rig.addLevel(room);
  expect(countShadowProxies(scene)).toBe(proxiesBefore + 1);
  rig.removeLevel(room);
  expect(countShadowProxies(scene)).toBe(proxiesBefore);
  expect(room.children[0].castShadow).toBe(true);
  rig.addLevel(room); rig.removeLevel(room);
  expect(countShadowProxies(scene)).toBe(proxiesBefore);
});
it('keeps actors out of static merges, even if their level was added first', () => {
  const { rig, scene } = makeTestRig();
  const room = new THREE.Group(), door = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  room.add(door); scene.add(room);
  rig.addLevel(room); rig.addActor(door);
  expect(door.castShadow).toBe(true);
  expect(door.userData.mergedShadow).toBeFalsy();
});
```

`countShadowProxies(scene)` is a local test helper counting objects with `userData.shadowProxy`.

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** `src/levels.js` and wire it into the rig (`update()` calls `levels.update()` before `contact.commit()`).
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: addLevel/removeLevel/addActor/removeActor`

---

### Task 7: The `post` option

**Files:**
- Modify: `src/post.js` (new `createPostNode`), `src/daylight.js` (`exposureTarget`), `src/sky.js` (`setExposureScale`), `src/rig.js`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Produces: `createPostNode(colorNode, quality, { context, config }) => { node, gradeAmount, setCustomLUT }` in `src/post.js`: bloom (if `quality.bloom`), `displayOf`, grain (if `quality.grain`). Exported publicly.
- Produces: `createDaylight(..., { exposureTarget = renderer })`: exposure is written to `exposureTarget.toneMappingExposure`; the base is read from it.
- Produces: `sky.setExposureScale(k)`: multiplies sun intensity (applied inside `setLight`) and `uniforms.gain` by `k`.
- Produces: `rig.postMode: 'kit' | 'node' | 'none'`; `rig.post` is the `createPost` result in `'kit'` and `null` otherwise.
- Produces: rig behaviour per mode (table in spec):
  - `'kit'`: as today; `createPost` writes tone mapping through the ledger.
  - `'node'`: no `createPost`, no mirror, no AO prepass. `rig.outputNode(colorNode)` returns `createPostNode(...).node`; tone mapping written through the ledger; `rig.render()` throws with the fix "post: 'node' renders through your pipeline; call renderPipeline.render() and set pipeline.outputColorTransform = false".
  - `'none'`: no post; renderer settings untouched; daylight writes to a private `{ toneMappingExposure: 1 }`; each `update()` calls `sky.setExposureScale(private / renderer.toneMappingExposure)`; `rig.render()` calls `renderer.render(scene, camera)`.

- [ ] **Step 1: Write the failing tests**

```js
it('leaves renderer tone mapping alone with post: none', () => {
  const { rig, renderer } = makeTestRig({ post: 'none', rendererToneMapping: THREE.NeutralToneMapping, rendererExposure: 0.8 });
  for (let i = 0; i < 5; i++) rig.update(1 / 60);
  expect(renderer.toneMapping).toBe(THREE.NeutralToneMapping);
  expect(renderer.toneMappingExposure).toBe(0.8);
});
it('returns an output node with post: node and refuses rig.render()', () => {
  const { rig } = makeTestRig({ post: 'node' });
  expect(rig.post).toBeNull();
  expect(rig.outputNode(vec4(0.5)).isNode).toBe(true);
  expect(() => rig.render()).toThrow(/outputColorTransform = false/);
});
it('owns tone mapping with post: kit', () => {
  const { rig, renderer } = makeTestRig({ post: 'kit', rendererToneMapping: THREE.NoToneMapping });
  expect(renderer.toneMapping).not.toBe(THREE.NoToneMapping);
  expect(rig.ledger.original(renderer, 'toneMapping')).toBe(THREE.NoToneMapping);
});
```

`makeTestRig` gains `rendererToneMapping` and `rendererExposure` options.

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: post option (kit, node, none)`

---

### Task 8: Before/after toggle

**Files:**
- Modify: `src/rig.js`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Consumes: `rig.ledger`, `rig.owned`.
- Produces: `rig.setEnabled(on: boolean): void`, `rig.enabled: boolean`. Off: `ledger.revert()`, every object in `rig.owned` hidden, kit pool lights at zero, `update()` skips kit systems, `rig.render()` calls `renderer.render(scene, camera)`. On: `ledger.reapply()`, owned objects shown, normal behaviour.

- [ ] **Step 1: Write the failing tests**

```js
it('restores the game\'s look and returns to the kit look without drift', () => {
  const scene = new THREE.Scene(), gameSun = new THREE.DirectionalLight('#fff', 2), fill = new THREE.AmbientLight('#fff', 1);
  scene.add(gameSun, fill);
  const { rig, renderer } = makeTestRig({ scene, sun: 'drive', rendererExposure: 1 });
  rig.update(1 / 60);
  const kitState = [fill.intensity, gameSun.castShadow, renderer.toneMapping, scene.environment];
  for (let i = 0; i < 3; i++) {
    rig.setEnabled(false);
    expect(fill.intensity).toBe(1);
    expect(scene.environment).toBeNull();
    expect(rig.sky.dome.visible).toBe(false);
    rig.setEnabled(true); rig.update(1 / 60);
  }
  expect([fill.intensity, gameSun.castShadow, renderer.toneMapping, scene.environment]).toEqual(kitState);
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: setEnabled before/after toggle`

---

### Task 9: `adoptLights`

**Files:**
- Create: `src/adopt.js` (`createLightAdopter`)
- Modify: `src/rig.js` (`pools` option, `rig.adoptLights`, `rig.releaseLights`)
- Test: `tests/dropin.test.js`

**Interfaces:**
- Consumes: `createLampPools`, `createLampPoolController` (`lamps.js`); `createSpotLightPool`, `createSpotLightController` (`areaLights.js`); `rig.ledger`.
- Produces: rig option `pools: { point, spot, spotShadows }`, defaults `{ point: quality.lampLights.dynamic, spot: 2, spotShadows: 1 }`; pools are created at rig creation, added to `rig.owned`, and exposed as `rig.pools: { point: PointLight[], spot: SpotLight[] }`.
- Produces: `rig.adoptLights(lights: Light[]): { adopted: Light[], skipped: { light, reason }[] }` and `rig.releaseLights(lights?: Light[])`. For each adopted point or spot light, the adopter installs an own-property accessor on `intensity`: the setter stores the game's value in `light.userData.directedLighting.intensity`, the getter returns `0`. It turns `castShadow` off through the ledger (warn once: "one-time shader recompile"). Pool sources are objects with getters reading the original's world position, colour, `userData.directedLighting.intensity`, `distance`, `angle`, `penumbra`, `map`, target world position and `visible`, so game animation keeps working. Release removes the accessor and restores the stored intensity. Lights beyond pool capacity are `skipped` with reason `'pool full'` and a `console.warn` naming the `pools` value to set.

- [ ] **Step 1: Write the failing tests**

```js
it('tracks a game light that the game animates after adoption', () => {
  const { rig, scene } = makeTestRig({ pools: { point: 2, spot: 0, spotShadows: 0 } });
  const torch = new THREE.PointLight('#f80', 5, 10); scene.add(torch);
  rig.adoptLights([torch]);
  torch.intensity = 7; torch.position.set(1, 2, 3);
  rig.update(1); rig.update(1);
  const slot = rig.pools.point.find((l) => l.intensity > 0);
  expect(slot.position.toArray()).toEqual([1, 2, 3]);
  expect(slot.intensity).toBeCloseTo(7);
  expect(torch.intensity).toBe(0);
});
it('keeps a value the game set only once, before adoption', () => {
  const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
  const lamp = new THREE.PointLight('#fff', 4, 10); scene.add(lamp);
  rig.adoptLights([lamp]); rig.update(1); rig.update(1);
  expect(rig.pools.point[0].intensity).toBeCloseTo(4);
  rig.releaseLights([lamp]);
  expect(lamp.intensity).toBe(4);
});
it('reports lights that do not fit the pools', () => {
  const { rig, scene } = makeTestRig({ pools: { point: 1, spot: 0, spotShadows: 0 } });
  const a = new THREE.PointLight(), b = new THREE.PointLight(); scene.add(a, b);
  const res = rig.adoptLights([a, b]);
  expect(res.skipped).toEqual([{ light: b, reason: 'pool full' }]);
});
```

The pool controller's `share` multiplier must be `1` for adopted sources (`createLampPoolController.update(camera, dt, 1)`).

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: adoptLights with live-tracked pool sources`

---

### Task 10: `adoptMaterials`

**Files:**
- Modify: `src/adopt.js` (`adoptMaterials`), `src/rig.js` (`rig.adoptMaterials`; remove the upgrade half of `prepareGLTF`, leaving detection results in its return value)
- Test: `tests/dropin.test.js`; update the `prepareGLTF` test in `tests/lighting.test.js` to call `adoptMaterials` for the upgrade assertions

**Interfaces:**
- Produces: `adoptMaterials(root, { env, lightSets, context, patterns, ledger }) => { upgraded: { mesh, slot, from, to, kind }[], skipped: { mesh, slot, reason }[] }`. Per material slot (arrays handled per index). Kinds `glass`, `water`, `foliage` detected by `userData.directedLighting.kind` or `DEFAULT_GLTF_PATTERNS`. Authored `map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap`, `emissiveMap` are copied onto the upgraded material when present. Foliage passes the source `map` as `albedo` (fixes today's wrong `map:` argument). If `inspectMaterials` estimates the upgraded material over 16 samplers, the slot is reverted and reported in `skipped` with reason `'sampler budget'`. Swaps go through the ledger.
- Produces: `rig.adoptMaterials(root)`.

- [ ] **Step 1: Write the failing tests**

```js
it('upgrades each slot of a multi-material mesh separately and keeps authored maps', () => {
  const { rig, scene } = makeTestRig();
  const map = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const glass = new THREE.MeshStandardMaterial({ name: 'window_glass', normalMap: map });
  const frame = new THREE.MeshStandardMaterial({ name: 'frame' });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), [frame, glass]); scene.add(mesh);
  const res = rig.adoptMaterials(mesh);
  expect(mesh.material[0]).toBe(frame);
  expect(mesh.material[1].isMeshPhysicalNodeMaterial).toBe(true);
  expect(mesh.material[1].normalMap).toBe(map);
  expect(res.upgraded.map((u) => [u.slot, u.kind])).toEqual([[1, 'glass']]);
});
it('passes the authored map to foliage as albedo', () => {
  const { rig, scene } = makeTestRig();
  const map = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const leaf = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ name: 'leaves', map }));
  scene.add(leaf); rig.adoptMaterials(leaf);
  expect(leaf.material.userData.trace.map).toBe(map);
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: adoptMaterials per slot, preserving authored maps`

---

### Task 11: `overhaul`

**Files:**
- Modify: `src/rig.js`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Consumes: Tasks 5, 6, 9, 10.
- Produces: option `overhaul: true | { actors?: Object3D[], animations?: AnimationClip[] }`. Sets defaults `sun: 'drive'`, `post: 'kit'` (explicit options win). Applies to the scene at creation and to every root later passed to `rig.prepareGLTF(gltfOrRoot)` (which then also reads `gltf.animations`): `adoptLights` on all point and spot lights, `adoptMaterials`, `addActor` on skinned meshes, objects named by any animation track (`THREE.PropertyBinding.parseTrackName(track.name).nodeName` resolved with `root.getObjectByName`), and listed `actors`; `addLevel` on each remaining top-level child of the root that contains opaque meshes.
- Produces: `rig.overhaul: { levels: Object3D[], actors: Object3D[] } | null`.

- [ ] **Step 1: Write the failing tests**

```js
it('classifies animated objects and listed actors as actors, the rest as level', () => {
  const root = new THREE.Group();
  const wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); wall.name = 'wall';
  const door = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); door.name = 'door';
  const crate = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); crate.name = 'crate';
  root.add(wall, door, crate);
  const clip = new THREE.AnimationClip('open', 1, [new THREE.NumberKeyframeTrack('door.rotation[y]', [0, 1], [0, 1])]);
  const { rig, scene } = makeTestRig({ overhaul: { actors: [crate] } });
  scene.add(root); rig.prepareGLTF({ scene: root, animations: [clip] });
  expect(rig.actors).toEqual(expect.arrayContaining([door, crate]));
  expect(rig.overhaul.levels).toContain(wall);
  expect(door.userData.mergedShadow).toBeFalsy();
});
it('lets explicit options override the overhaul defaults', () => {
  const { rig } = makeTestRig({ overhaul: true, post: 'none' });
  expect(rig.postMode).toBe('none');
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: overhaul option`

---

### Task 12: `rig.check()`

**Files:**
- Create: `src/check.js`
- Modify: `src/rig.js` (`rig.check`; count `rig.render()` calls), `src/index.js`, `types/index.d.ts`
- Test: `tests/dropin.test.js`

**Interfaces:**
- Produces: `runChecks(rig) => { ok: boolean, items: { id: string, status: 'pass' | 'warn' | 'fail', message: string, fix: string | null }[] }`; `ok` is false only on any `fail`. `rig.check()` returns it.
- Item ids and conditions:

| id | fail / warn when | fix text must name |
|---|---|---|
| `sky-radius` | fail: `sky.radius > 0.95 * camera.far` | `camera.far` |
| `environment` | fail: `scene.environment` null while enabled; pass with note when `respected.environment` | `scene.environment` |
| `foreign-lights-node` | fail: any non-owned material has a `lightsNode` that excludes a visible non-owned light | the material name and `lightsNode` |
| `actor-merged` | fail: any actor (or descendant mesh) has `userData.mergedShadow` | `removeLevel` / `addActor` |
| `sampler-budget` | fail: `inspectMaterials(scene).overBudget > 0`; warn: `nearBudget > 0` | the material names |
| `duplicate-sun` | warn: `sun: 'add'` and `otherSuns.length > 0` | `sun: 'drive'` |
| `fill-doubled` | warn: `sun: 'add'` and any ambient/hemisphere light at full intensity | `fillScale` |
| `render-loop` | fail: `post: 'kit'`, ≥ 60 `update()` calls and 0 `render()` calls since creation | `rig.render()` |
| `world-scale` | warn: largest extent of the scene's non-owned bounding box > `2000 * worldScale` | `worldScale: 100` |
| `pools` | warn: any `adoptLights` skip with `'pool full'` | the `pools` value |
| `takeover` | pass, informational: which of adoptLights, adoptMaterials, addLevel, addActor were used | none |
| `levels` | pass, informational under overhaul: names of objects classified as level | `actors` |

- [ ] **Step 1: Write the failing tests** — one test per row: build the condition with `makeTestRig`, assert the item's `status` and that `fix` matches the named term. Example:

```js
it('fails sky-radius when the camera far plane is too short', () => {
  const { rig, camera } = makeTestRig({ far: 1000 });
  rig.sky.setRadius(5000);
  const item = rig.check().items.find((i) => i.id === 'sky-radius');
  expect(item.status).toBe('fail');
  expect(item.fix).toMatch(/camera\.far/);
});
it('fails render-loop when rig.render() is never called', () => {
  const { rig } = makeTestRig({ post: 'kit' });
  for (let i = 0; i < 60; i++) rig.update(1 / 60);
  expect(rig.check().items.find((i) => i.id === 'render-loop').status).toBe('fail');
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** `src/check.js`.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: rig.check() with agent-actionable fixes`

---

### Task 13: Debug global and the `check` command

**Files:**
- Modify: `src/rig.js` (`debug` option), `bin/directed-lighting.mjs`
- Test: `tests/dropin.test.js` (global); the command is covered by Task 14's render test

**Interfaces:**
- Produces: when `debug: true` or the page URL has `dl-debug=1`, the rig sets `globalThis.__directedLighting = rig` (unless that already holds an object with a `check` function).
- Produces: `npx directed-lighting check --url <url>` waits up to 60 s for `window.__directedLighting`, then for 60 frames; if `check` is a function, saves its report into `audit.json` and exits `1` when `report.ok === false`. Console output lists each `fail` and `warn` with its `fix`. If no rig appears, exits `2` with "No directed-lighting rig found at <url>. Create the rig with { debug: true } or add ?dl-debug=1 to the URL."

- [ ] **Step 1: Write the failing test**

```js
it('exposes itself for headless checks only when asked', () => {
  delete globalThis.__directedLighting;
  makeTestRig();
  expect(globalThis.__directedLighting).toBeUndefined();
  const { rig } = makeTestRig({ debug: true });
  expect(globalThis.__directedLighting).toBe(rig);
  delete globalThis.__directedLighting;
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the option and the command changes.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: debug global and rig-aware check command`

---

### Task 14: Drop-in render test

**Files:**
- Create: `tests/render/harness.mjs`, `tests/render/dropin.test.mjs`, `demo/dropin.html`, `demo/dropin.js`
- Modify: `tests/render/scenes.test.mjs` (import from the harness), `package.json` (restore `"test:render": "node --test --test-concurrency=1 tests/render/"`)

**Interfaces:**
- Produces: `harness.mjs` exports `startHarness()` (Vite on a free port + Chrome), `stopHarness()`, `openPage(path, query) => { page, problems() }`, `renderFrames(page, n)`, `regionLuma(page, [x0, y0, x1, y1])` (fractions of the canvas, mean luma 0–255). If `playwright-core` is missing, `startHarness` throws "Render tests need playwright-core: npm install --no-save playwright-core".
- Produces: `demo/dropin.js` builds the "Why now" scene (ground, two buildings, crate, ball, one `PointLight` at intensity 80, camera at `(7, 4, 9)` looking at `(0, 1, 0)`) with options from the URL (`far`, `sun`, `post`), imports only from `../src/index.js`, uses `createDirectedLighting(..., { debug: true })`, calls `addActor(crate)` and `addLevel` on the buildings, and exposes `window.__dropin = { setLamp(on), moveCrate(x), addMetalBox() }`.

- [ ] **Step 1: Write the failing tests** in `tests/render/dropin.test.mjs`

```js
test('sky is visible with camera.far = 1000', async () => {
  const { page, problems } = await openPage('/dropin.html', 'far=1000');
  await renderFrames(page, 30);
  assert.ok(await regionLuma(page, [0, 0, 1, 0.15]) > 60);
  assert.deepEqual(problems(), []);
});
test('the game point light visibly lights the scene', async () => { /* setLamp(false) vs true: mean abs luma difference over the lamp region [0.3, 0.45, 0.6, 0.8] > 3 */ });
test('the crate shadow follows the crate', async () => { /* luma of the crate's original shadow region rises by > 5 after moveCrate(3) */ });
test('a mesh added after setup reflects the sky', async () => { /* addMetalBox(); its screen region luma > 30 */ });
test('rig.check() passes and the check command exits 0', async () => { /* run bin/directed-lighting.mjs check --url <dropin url> as a child process; expect exit code 0 */ });
```

Region fractions for the lamp, shadow and metal box are measured once in Step 3 and written into the tests as constants.

- [ ] **Step 2: Run** `npm install --no-save playwright-core && npm run test:render` — Expected: dropin tests FAIL (page missing); scene tests PASS.
- [ ] **Step 3: Implement** the harness, page and scene; refactor `scenes.test.mjs` onto the harness.
- [ ] **Step 4: Run** `npm run test:render` — Expected: all pass, including the existing scene cases.
- [ ] **Step 5: Commit** `test: drop-in render test through public exports`

---

### Task 15: Agent guide

**Files:**
- Create: `INTEGRATION.md`, `llms.txt`
- Modify: `README.md` (quick start), `package.json` (`files` gains `INTEGRATION.md`, `llms.txt`), `CLAUDE.md`, `AGENTS.md`
- Test: `tests/lighting.test.js` (package contents)

**Interfaces:**
- Produces: `INTEGRATION.md` with, in order: install (npm, and `npm install github:idnn-productions/directed-lighting#<tag>` with "pin a tag or commit"); the recommended workflow from the spec (worktree → install → coexist → `rig.check()` until `ok` → run dev server and send the person the URL with `dl-debug=1` → offer take-over steps one at a time); one section per option (`sun`, `post`, `overhaul`, `worldScale`, `pools`, `environment`, `autoShadows`, `fillScale`, `debug`) with the exact call, what it changes in the game, and the `check()` item that verifies it; levels and actors; `adoptLights`, `adoptMaterials`; `setEnabled` before/after toggle and how to wire a key to it; the `post: 'node'` stage list and `outputColorTransform = false`; `npx directed-lighting check`.
- Produces: `llms.txt` per the llms.txt convention: one-line summary, then links to `INTEGRATION.md`, `README.md`, `types/index.d.ts`.

- [ ] **Step 1: Write the failing test**

```js
it('ships the agent guide in the package', () => {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  expect(pkg.files).toEqual(expect.arrayContaining(['INTEGRATION.md', 'llms.txt']));
  const guide = readFileSync(join(PKG_ROOT, 'INTEGRATION.md'), 'utf8');
  for (const term of ["sun: 'drive'", "post: 'node'", 'overhaul', 'rig.check()', 'setEnabled', 'github:idnn-productions/directed-lighting#']) expect(guide).toContain(term);
});
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Write** the guide, `llms.txt`, README quick start (matching the guide's coexist example), and update `CLAUDE.md`/`AGENTS.md` architecture notes (ledger, levels/actors, `prepareGLTF` no longer registers static).
- [ ] **Step 4: Run** `npm test && npm pack --dry-run | grep -E "INTEGRATION.md|llms.txt"` — Expected: tests pass; both files listed.
- [ ] **Step 5: Commit** `docs: agent integration guide and llms.txt`
