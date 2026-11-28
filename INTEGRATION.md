# Integrating directed-lighting into a three.js game

This guide is for an AI coding agent adding the kit to someone else's three.js game. A person reviews the result in a browser. Follow the steps in order. Every call below matches the shipped API (`src/rig.js`, `types/index.d.ts`).

The kit has two ways in:

- **Coexist** (the default). The game keeps its lights, materials, camera, loop and objects. The kit adds sky, sun shadows, sky reflections, atmosphere and post around them.
- **Take over** (opt-in steps). The game hands pieces of its lighting to the kit: levels, actors, lights, materials. Each step works on its own. `overhaul: true` does all of them in one call.

Start with coexist. Offer take-over steps afterwards, one at a time.

## Requirements

- three.js `0.187.x` (the peer dependency). Check with `npm ls three`.
- The game renders with `WebGPURenderer` from `three/webgpu`. A game on the classic `WebGLRenderer` from `three` cannot use the kit without porting its renderer first. Ask the person before you do that.
- A browser with WebGPU (current Chrome or Edge).

## Recommended workflow

1. **Create a git worktree in the host game**, so the integration stays off the game's main branch:
   `git worktree add ../game-lighting -b directed-lighting`, then work in `../game-lighting`.
2. **Install the kit** (see [Install](#install)).
3. **Integrate coexist mode** (see [Coexist in five steps](#coexist-in-five-steps)).
4. **Run `rig.check()` until `ok` is true.** Apply each `fix` as written. Fix warnings too unless the fix text says the warning can be left.
5. **Run the game's dev server and send the person the URL** with `dl-debug=1` and the before/after key (see [Verify and show the person](#verify-and-show-the-person)).
6. **Offer take-over steps one at a time** (see [Take over](#take-over)). Review each one the same way before the next.

## Install

Install from GitHub. The package is not on npm yet, so do not run `npm install directed-lighting`: that name is not this kit. The repository is public, so no login or token is needed.

Pin a commit, never a branch. Get the latest commit SHA, then install it:

```sh
git ls-remote https://github.com/idnn-productions/directed-lighting HEAD
# prints "<sha>	HEAD"
npm install github:idnn-productions/directed-lighting#<sha>
```

Once the repository has release tags, pin a tag instead: `npm install github:idnn-productions/directed-lighting#<tag>` (list them with `git ls-remote --tags https://github.com/idnn-productions/directed-lighting`). Once the package is published on npm, `npm install directed-lighting` also works.

The package ships its source with no build step, so a git install works as is. After installing, this guide is at `node_modules/directed-lighting/INTEGRATION.md` and the types are at `node_modules/directed-lighting/types/index.d.ts`.

## Coexist in five steps

### 1. Use a renderer the kit can draw with

Either replace the game's renderer with the kit's:

```js
import { createRenderer } from 'directed-lighting';

const { renderer } = await createRenderer(); // WebGPU, shadow maps on, raised device limits
```

Or keep the game's own `WebGPURenderer` and give it what the kit needs:

```js
import * as THREE from 'three/webgpu';
import { queryAdapterLimits } from 'directed-lighting';

// Same powerPreference for the limits query and the renderer, so both use the same adapter.
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  powerPreference: 'high-performance',
  requiredLimits: await queryAdapterLimits(undefined, 'high-performance'),
});
await renderer.init();
renderer.shadowMap.enabled = true; // the kit does not turn shadow maps on itself
```

What it changes: `createRenderer` sets `shadowMap.enabled = true`, ACES tone mapping and device limits the kit's post needs (up to 48 bytes of colour attachments per sample; WebGPU's default is 32). The kit never turns shadow maps on itself, because that would also turn on the shadows of the game's own lights. Check item `renderer` fails when `shadowMap.enabled` is false while the kit has a sun, or when the device's limits are below what `post: 'kit'` needs.

### 2. Create the rig after the game's scene, camera and lights exist

```js
import { createDirectedLighting } from 'directed-lighting';

const rig = createDirectedLighting(renderer, scene, camera);
```

What it changes in the game, by default (`sun: 'drive'`, `post: 'kit'`):

- Sets `scene.environment` to the kit's sky, unless the game already set one. Every material gets sky reflections, including ones added later.
- Sets `scene.fogNode`, unless the game set `scene.fogNode` or a classic `scene.fog`.
- Drives the game's brightest shadow-casting `DirectionalLight` as the sun (direction, colour, shadow setup). With no directional light it adds its own, and switches to a game sun added later.
- Multiplies the game's `AmbientLight` and `HemisphereLight` intensities by `fillScale` (0.35), unless the game set its own `scene.environment`.
- Fits the sky dome inside `camera.far`. It reads `camera.far` and never writes it.
- On the first `rig.update()` and every 60th after, turns on `castShadow` and `receiveShadow` for every mesh with at least one non-transparent material.
- Owns `renderer.toneMapping` and `renderer.toneMappingExposure`.

It never sets `lightsNode` on the game's materials, so the game's own lights keep working. It never moves, hides or replaces the game's objects. Every write goes through `rig.ledger`, so `rig.setEnabled(false)` puts back the game's values.

### 3. Replace the render call in the game's loop

```js
const timer = new THREE.Timer();
renderer.setAnimationLoop(() => {
  timer.update();
  game.update(timer.getDelta()); // the game's own logic, unchanged
  rig.update(timer.getDelta());
  rig.render(); // in place of renderer.render(scene, camera)
});
```

Call `rig.update(dt)` once per frame, after the game has moved the camera. Each call centres the sky dome and stars on the camera, so the sky stays inside `camera.far` wherever the camera goes, and centres the sun's shadow map on the camera too. To centre the shadow on the player instead, pass a target: `rig.update(dt, { target: player.position })` (the sky still follows the camera). `THREE.Clock` is deprecated in r187; use `THREE.Timer`. If the game has its own `RenderPipeline` or its own post, see [`post`](#post).

### 4. Optional: mark static and moving parts

Coexist already gives every opaque mesh live shadows. For a large static level, merging its shadows is cheaper:

```js
rig.addLevel(levelRoot); // static: merged into one shadow proxy
rig.addActor(door);      // moves: never merged, gets a contact shadow
```

See [Levels and actors](#levels-and-actors) before doing this. A moving object merged into a level leaves its shadow behind.

### 5. Wire the before/after key and the debug flag

```js
addEventListener('keydown', (e) => {
  if (e.code === 'KeyB') rig.setEnabled(!rig.enabled);
});
```

Pick a key the game does not use (check its input code first). Open the page with `?dl-debug=1` so `npx directed-lighting check` can find the rig, or create the rig with `{ debug: true }` during the review.

The complete coexist example, as it runs in the kit's own render test (`demo/dropin.js` in the GitHub repo; `demo/` is not in the installed package):

```js
import * as THREE from 'three/webgpu';
import { createRenderer, createDirectedLighting } from 'directed-lighting';

const { renderer } = await createRenderer();
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

// The game's scene, camera and lights, as they were before the kit.
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 2000);
// ...the game's meshes and lights...

const rig = createDirectedLighting(renderer, scene, camera);
addEventListener('keydown', (e) => {
  if (e.code === 'KeyB') rig.setEnabled(!rig.enabled);
});

const timer = new THREE.Timer();
renderer.setAnimationLoop(() => {
  timer.update();
  rig.update(timer.getDelta());
  rig.render();
});
```

## Verify and show the person

1. After a few seconds of frames, run `rig.check()`: in code, or in the browser console as `__directedLighting.check()` on a page opened with `?dl-debug=1`. It returns `{ ok, items: [{ id, status, message, fix }] }`. `ok` is false only when an item has `status: 'fail'`. Apply each `fix` as written. See [Troubleshooting](#troubleshooting) for every item id.
2. Start the game's dev server (for example `npm run dev`). Note its URL.
3. Run the headless check against that URL with `dl-debug=1` added:

   ```sh
   npx directed-lighting check --url "http://localhost:5173/?dl-debug=1"
   ```

   It opens the page in Chrome, waits for the rig and 60 frames, runs `rig.check()`, prints each `WARN` and `FAIL` with its fix, and saves `audit-out/still.png` and `audit-out/audit.json` (change the folder with `--out <dir>`). Look at `still.png` yourself. Exit codes: `0` pass; `1` a check or budget failed, or the page threw an error or logged a WebGPU/Three.js/lighting console error (WebGPU validation errors are logged, not thrown; unrelated console errors are printed as warnings unless `--strict-console` is passed); `2` could not run (no browser driver, browser did not start, URL unreachable, no rig found, frames timed out, or reading the rig threw). It needs `playwright` (`npm i -D playwright`, then `npx playwright install chromium`), or `playwright-core` with Google Chrome installed. Chrome must support WebGPU. Other flags: `--wait-ms <n>`, `--frames-timeout-ms <n>`, `--strict-console`, `--headed`.
4. Send the person the URL with `?dl-debug=1`. Tell them which key flips the kit on and off (for example `B`) and what to look at: the sky, the sun shadows, reflections on metal, and that the game's own lights still work.

`rig.check()` passing does not prove the frame looks right. The person's review does.

## Options

Pass options as the fourth argument: `createDirectedLighting(renderer, scene, camera, { ... })`. Every option below is optional.

### `sun`

`sun: 'drive'` (default), `'add'` or `'none'`.

- `sun: 'drive'`: drives the game's brightest shadow-casting `DirectionalLight` (else its brightest one) as the sun and dims its ambient and hemisphere fills by `fillScale`. With no directional light, the kit adds its own sun and switches to the game's once one appears (shaders recompile once, with a warning). Other directional lights stay as they are, listed in `rig.otherSuns`.
- `sun: 'add'`: always adds the kit's sun and never touches the game's lights.
- `sun: 'none'`: no kit sun. The game's lighting stays exactly as it was; the kit adds sky, environment and post.

Verify: `rig.sunSource` is `'game'`, `'kit'` or `'none'`. Check item `duplicate-sun` warns when the game has other lit directional lights (`'drive'`: the ones it does not drive; `'add'`: any), and `fill-doubled` warns about full-strength fills with `'add'`.

### `post`

`post: 'kit'` (default), `'node'` or `'none'`.

- `post: 'kit'`: the kit renders the frame through its own pipeline. Call `rig.render()` each frame in place of `renderer.render(scene, camera)`. The kit owns tone mapping and exposure. Right for most games, which have no post of their own.
- `post: 'node'`: for a game with its own `RenderPipeline`. The kit builds bloom, tone mapping, LUT and live grading, vignette and grain as one node. Set it as the pipeline's output and turn off the pipeline's own colour transform:

  ```js
  import * as THREE from 'three/webgpu';
  import { pass } from 'three/tsl';
  import { createDirectedLighting } from 'directed-lighting';

  // renderer, scene and camera are the game's (see steps 1 and 2).
  const rig = createDirectedLighting(renderer, scene, camera, { post: 'node' });
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false; // the kit's node tone maps and converts colour itself
  pipeline.outputNode = rig.outputNode(pass(scene, camera)); // or the game's own scene colour node

  const timer = new THREE.Timer();
  renderer.setAnimationLoop(() => {
    timer.update();
    rig.update(timer.getDelta());
    pipeline.render(); // not rig.render(), which throws with post: 'node'
  });
  ```

  AO, contact shadows, SSR, SSGI, TRAA, motion blur, volumetrics and depth of field are `post: 'kit'` only. The kit owns `renderer.toneMapping` and exposure. While disabled, the node passes the colour through with the game's own tone mapping.
- `post: 'none'`: lighting only. The game keeps calling `renderer.render(scene, camera)` (or `rig.render()`, which does the same). Renderer settings are untouched; the kit scales its sun and sky to the game's `toneMappingExposure`.

Verify: check item `render-loop` fails when `post: 'kit'` and `rig.update()` ran 60 times without `rig.render()`.

### `overhaul`

`overhaul: true`, or `overhaul: { actors: [...], animations: [...] }`. Makes the kit the scene's lighting in one call, the same as the take-over steps by hand. Use it for new projects or full conversions, after asking the person.

```js
const rig = createDirectedLighting(renderer, scene, camera, {
  overhaul: { actors: [door, crate], animations: gltf.animations },
});
```

At creation it runs, on everything already in the scene: `adoptMaterials`, `adoptLights` on every point and spot light, `addActor` on skinned meshes (as their armature), on objects that animation tracks name and on listed `actors`, then `addLevel` on each other top-level child of the scene that holds opaque meshes. It defaults `sun: 'drive'` and `post: 'kit'`; options you pass win.

Models loaded later: call `rig.prepareGLTF(gltf)`. Under overhaul it takes the model over the same way, reading `gltf.animations`, and accepts `{ actors, animations }` for that call. Calling `rig.prepareGLTF(gltf)` before `scene.add(gltf.scene)` is fine.

Granularity differs. At creation, each top-level child of the scene becomes one level. Through `rig.prepareGLTF(root)`, each child of `root` becomes its own level. So the same model is one level when it was in the scene at creation, and several levels when prepared later.

The kit cannot know what the game moves. List every object the game moves by code (doors, crates, platforms) in `actors`.

Verify: check item `levels` lists what overhaul merged as static. Read it and move anything that moves into `actors`. `takeover` lists which steps ran. `rig.overhaul` returns `{ levels, actors }`.

### `worldScale`

Scene units per metre. Default `1`. Pass `worldScale: 100` for a game modelled in centimetres. It scales fog, shadow reach, sky size, dust and contact shadows together.

Verify: check item `world-scale` warns when the game's meshes span more than `2000 * worldScale` units. Measure a character or door before changing it: about 2 units tall means metres.

### `pools`

Sizes of the fixed light pools `rig.adoptLights` fills: `pools: { point, spot, spotShadows }`. Defaults: `point` from the quality preset, `spot: 2`, `spotShadows: 1`. They are fixed when the rig is created, so adding lights later never recompiles shaders. Each shadowed spot costs one of the 16 samplers in every lit material.

```js
const rig = createDirectedLighting(renderer, scene, camera, { pools: { point: 8, spot: 4, spotShadows: 1 } });
```

Verify: check item `pools` warns when lights were skipped because a pool was full, and names the `pools` value to set.

### `environment`

`environment: 'sky'` (default) uses the kit's sky capture. Pass a loaded `THREE.Texture` to use your own instead. Either way, a `scene.environment` the game already set stays in place.

Verify: check item `environment` fails when `scene.environment` is null while the rig is enabled.

### `autoShadows`

Default `true`: on the first update and every 60th after, the game's new meshes with any non-transparent material get `castShadow` and `receiveShadow`. A mesh skipped because every material was transparent is tested again on later scans. A mesh the game removes from the scene is restored to its original materials and shadow flags and dropped from `rig.ledger` on the next scan (unless it belongs to a level), so spawned and destroyed objects are not kept alive and one re-added later never gets stuck with kit materials or shadow flags. Pass `autoShadows: false` when the game sets its own shadow flags.

Verify: no check item covers it. Read `mesh.castShadow` on a few game meshes.

### `fillScale`

Default `0.35`. With `sun: 'drive'` (and no game `scene.environment`), each game `AmbientLight` and `HemisphereLight` intensity is multiplied by it, since the kit's sky light already fills the shadows. Pass `fillScale: 1` to keep them as they are.

Verify: `rig.ledger.has(light, 'intensity')` is true for a dimmed fill. With `sun: 'add'`, check item `fill-doubled` warns about undimmed fills.

### `debug`

`debug: true` sets `globalThis.__directedLighting = rig`, so `npx directed-lighting check` and the browser console can reach the rig. Opening the page with `?dl-debug=1` does the same without a code change. An existing `__directedLighting` with a `check` function is kept.

## Levels and actors

- `rig.addLevel(root)`: static geometry (an `Object3D` or an array of meshes). Its meshes merge into one shadow proxy and the originals stop casting (the proxy casts for them). Adding the same root again rebuilds it.
- `rig.removeLevel(root)`: removes and disposes its proxies and restores the meshes' shadow flags. Call it when unloading a room, before removing the room from the scene. Reloading leaves no stale shadows.
- `rig.addActor(object)`: anything that moves. Never merged, casts and receives normally, gets a contact-shadow footprint. A level that already merged it is rebuilt without it.
- `rig.removeActor(object)`: stops treating it as moving; a level it sits under merges it again.
- `rig.levels` and `rig.actors` list what is registered.

Without any `addLevel` or `addActor` call, nothing is merged and every opaque mesh casts live shadows. That is safe; levels are an optimisation.

`rig.prepareGLTF(gltf)` (without overhaul) sets shadow flags and path-tracer stand-ins, and lists glass, water and foliage slots it found in `detected`. It registers nothing as a level and swaps no materials. Pass static roots to `addLevel` and moving ones to `addActor` yourself.

Verify: check item `actor-merged` fails when an actor's mesh is inside a merged level shadow, with the calls that fix it.

## Take over

Each step works on its own and in any order. After each, run `rig.check()`, send the URL again and let the person compare with the before/after key.

### `rig.adoptLights(lights)`

Hands the game's `PointLight`s and `SpotLight`s to the kit's fixed pools, so adding lights never recompiles shaders.

```js
const { adopted, skipped } = rig.adoptLights([lampA, lampB, torch]);
```

The pool reads each light every update (world position, colour, intensity, distance, visibility; for spots also target, angle, penumbra and map), so game code that moves, flickers or switches a light keeps working. `rig.releaseLights(lights)` gives lights back; with no argument, all of them. `rig.isAdopted(light)` tells you which ones are adopted.

Caveats:

- While adopted, game code that reads `light.intensity` gets `0`. So do `light.clone()` and `light.toJSON()`. The value the game last wrote is in `light.userData.directedLighting.intensity`. Search the game for reads of `.intensity` on these lights before adopting them.
- Adopted point lights lose their shadows. Shadowed spots get the pool's shadow slots first, up to `pools.spotShadows`. Turning `castShadow` off causes a one-time shader recompile (warns once).
- Adopting a spot with a cookie `map` recompiles shaders once, and again whenever a pool slot switches between a textured and an untextured spot (warns once per light). Give every adopted spot the same map, or keep textured spots unadopted.
- Pool sizes are set up front with the [`pools`](#pools) option. Lights beyond them are skipped (`reason: 'pool full'`): they are not adopted and keep lighting the scene as ordinary scene lights. Once a slot is free (a bigger `pools` value, or `rig.releaseLights`), call `rig.adoptLights` on them again.
- A light the game removes from the scene goes dark.

Verify: check items `pools` and `takeover`.

### `rig.adoptMaterials(root)`

Upgrades glass, water and foliage material slots under `root` (a glTF result or an `Object3D`) to the kit's materials, per slot on multi-material meshes, keeping authored PBR maps (`map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap`, `emissiveMap`) unless the kit shader drives that channel itself.

```js
const { upgraded, skipped } = rig.adoptMaterials(gltf);
```

A slot is detected from its material name (and the mesh name on single-material meshes): glass `glass|window|crystal|lens|bottle`, water `water|pond|pool|river|lagoon|puddle`, foliage `leaf|leaves|foliage|canopy|bush|fern|hedge|grass`. A tag wins over names: `material.userData.directedLighting = { kind: 'glass' }` (or `'water'`, `'foliage'`, `'none'` to keep it as authored). Foliage needs a `map`.

- A slot whose upgrade would pass 16 samplers stays as authored, with a warning (`reason: 'sampler budget'`).
- Shadow flags: an all-glass or all-water mesh stops casting; a mixed glass and opaque mesh keeps casting; a mesh with foliage casts. Every upgraded mesh receives.
- `rig.adoptMaterials` may run before the model is added to the scene: it counts the rig's scene for the sampler check.
- The standalone `adoptMaterials(root, options)` export (no rig) counts `root`'s top ancestor. Call it after the model is in the scene, or pass `{ scene }`, for an exact sampler count.
- Upgraded materials keep the game's lights and the scene's environment. `setEnabled(false)` gives the game its materials back.

Verify: check items `sampler-budget` and `takeover`.

### Levels and actors

See [Levels and actors](#levels-and-actors). A new project calls `addLevel`, `addActor`, `adoptLights` and `adoptMaterials` from the start, or passes [`overhaul`](#overhaul).

## Before/after toggle: `setEnabled`

`rig.setEnabled(false)` shows the game's original look on the same camera. It reverts every ledger write (environment, fog, lights, shadow flags, materials, tone mapping and exposure), hides every kit-owned object, zeroes kit lights and gives adopted lights back. `rig.render()` then calls `renderer.render(scene, camera)`. `rig.setEnabled(true)` reapplies it all. `rig.enabled` reads the state.

```js
addEventListener('keydown', (e) => {
  if (e.code === 'KeyB') rig.setEnabled(!rig.enabled);
});
```

While disabled:

- `rig.update()` runs no kit system, so time of day pauses.
- `addLevel`, `removeLevel`, `addActor` and `removeActor` write to the scene immediately, even though the rig is off, so the "before" view is no longer the game's. Make these calls while enabled, or toggle on and off again to refresh it. `adoptLights` and `adoptMaterials` wait for `setEnabled(true)`.
- With `post: 'node'` the pipeline keeps rendering `rig.outputNode()`, which passes the colour through with the game's tone mapping.

## Removing the kit: `dispose`

`rig.dispose()` takes the kit out of the game for good. Call it before the game drops the scene (a level switch), before creating a new rig on the same scene, and in a hot-reload handler, for example with Vite: `import.meta.hot?.dispose(() => rig.dispose())`.

It reverts every ledger write (environment, fog, the driven sun, dimmed fills, shadow flags, adopted lights and materials, tone mapping and exposure), removes every kit-owned object from the scene (sky, stars, kit sun, light pools, level proxies, contact shadows, dust) and frees their geometry, materials and render targets, and deletes `globalThis.__directedLighting` if it points at this rig. Called while disabled, it leaves the game's current values as they are. Calling it twice does nothing. Afterwards `rig.update()` does nothing and `rig.render()` calls `renderer.render(scene, camera)`; create a new rig to bring the kit back.

Verify: after `rig.dispose()`, no object of the old `rig.owned` is in the scene, and a new `createDirectedLighting` on the same scene dims fills only once (`fill.intensity` is `fillScale` times the game's value, not `fillScale` squared).

## Troubleshooting

Every `rig.check()` item, in report order. Each carries a `fix` to apply as written.

- `renderer` (fail): `renderer.shadowMap.enabled` is false while the kit has a sun (`sun: 'drive'` or `'add'`), so nothing gets sun shadows; or, with `post: 'kit'`, the WebGPU device's `maxColorAttachmentBytesPerSample` is below what the kit's scene pass writes, so WebGPU rejects the pipeline with console errors. Set `renderer.shadowMap.enabled = true` where the renderer is created, and create it with `createRenderer()` or with `requiredLimits: await queryAdapterLimits(undefined, 'high-performance')` (see step 1). The limits part is only checked in a browser.
- `sky-radius` (fail): the far side of the sky dome (its radius plus its distance from the camera) reaches past 95% of `camera.far`, so the far plane clips the sky. If the dome is off-centre, `rig.update(dt)` is not running every frame after the camera moves; otherwise raise `camera.far` or shrink the dome as the fix says.
- `environment` (fail): `scene.environment` is null while the rig is enabled, so materials get no sky light. Something cleared it after creation.
- `foreign-lights-node` (fail): a game material has a `lightsNode` that leaves out a visible game light, so that light does not reach it. The kit never sets one on the game's materials; look for game code (or an older kit version) that does.
- `actor-merged` (fail): an actor's mesh is inside a merged level shadow, so its shadow stays behind when it moves.
- `sampler-budget` (fail or warn): a material needs more than 16 texture samplers (fail: it will not compile) or is close to it (warn).
- `duplicate-sun` (warn): `sun: 'add'` put the kit's sun beside the game's directional light, so there are two suns and double shadows; or, with `sun: 'drive'`, the game has other lit directional lights besides the driven one (listed by name), which add their light and shadows to the sun's. Remove them or set their intensity to 0, or, if they are deliberate (a rim light), leave the warning.
- `fill-doubled` (warn): with `sun: 'add'`, a game ambient or hemisphere light is at full strength on top of the kit's sky light, so shadows look flat.
- `render-loop` (fail): `post: 'kit'`, but `rig.update()` ran 60 times and `rig.render()` never ran. Replace `renderer.render(scene, camera)` with `rig.render()`.
- `world-scale` (warn): the scene spans more than `2000 * worldScale` units, so it may be in centimetres and fog, shadows and sky would be too small.
- `pools` (warn): `adoptLights` skipped lights because a pool was full, so they still light the scene as ordinary scene lights, outside the kit's pools. Make room (bigger `pools`, or `rig.releaseLights`), then call `rig.adoptLights` on the skipped lights again.
- `takeover` (pass): lists which take-over calls ran (`adoptLights`, `adoptMaterials`, `addLevel`, `addActor`). Informational.
- `levels` (pass): lists what overhaul merged as static. Read it and make anything that moves an actor.

Other problems:

- No sun shadows at all: run `rig.check()` and read `renderer`.
- Black sky: run `rig.check()` and read `sky-radius`.
- `npx directed-lighting check` exits `2` with "No directed-lighting rig found": the URL is missing `?dl-debug=1` and the rig was not created with `{ debug: true }`.
- A game light seems dead after `adoptLights`: game code reads `light.intensity` and gets 0. Read `light.userData.directedLighting.intensity` instead, or release that light.
