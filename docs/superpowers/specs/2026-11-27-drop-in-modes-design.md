# Drop-in modes: coexist by default, take over in steps

Date: 2026-11-27
Status: awaiting approval

## Intent

`directed-lighting` is a kit anyone can drop into an existing Three.js r187 WebGPU game to make it look AAA. Almost every integration will be done by an AI coding agent working in someone else's game, with a person reviewing the result in the browser before it ships.

Two ways in:

- **Coexist** (the safe default): the game keeps its own lights, materials, camera, loop and objects. The kit adds sky, sun shadows, ambient light, reflections, atmosphere and post around them, and breaks nothing.
- **Take over** (the ideal, especially for new projects): the game hands pieces of its lighting to the kit, which pools, budgets and upgrades them for the full look.

## Why now

Running the README quick start on a plain game-like scene (ground, two buildings, a crate, a ball, one point light) produced no errors but broke four things silently:

1. **Black sky with a normal camera.** The sky dome sits 5000 units out (`ATMOSPHERE.dome` in `src/sky.js`); three's default far plane is 2000. With `far = 1000` the top of the frame measured luma 5/255, against 189 with `far = 9000`.
2. **The game's own lights do nothing.** `prepareGLTF` sets every material's `lightsNode` to `lights([sky.sun])` (`src/rig.js`), which excludes all other lights. The game's point light changed 0.1% of pixels.
3. **Moving objects lose their shadows.** `prepareGLTF` registers every non-skinned opaque mesh as static, so `mergeStillShadows` bakes the crate into the shadow proxy and turns its `castShadow` off. Its shadow stays behind when it moves.
4. **Meshes added later get no sky reflection.** `scene.environment` is never set, so a metal box the game added after setup rendered black.

The demo never caught these because it does not use the drop-in path.

## Goals

- An agent can install the kit from npm or straight from GitHub, follow instructions shipped inside the package, and integrate coexist mode into an unfamiliar game without breaking it.
- Coexist mode fixes all four failures above by construction.
- Take-over is a set of opt-in steps that can be adopted one at a time, or all at once in a new project.
- The kit reports its own state as a machine-readable check with an exact fix for every failure, so an agent can verify an integration without seeing the screen.
- A person can review the result quickly in the browser, including a before/after toggle on the same camera.

## Non-goals

- Probes, baked bounce light into the rig, metered exposure, and per-pass GPU budgets. These are sections 2–4 of `todo.md` and come later.
- New lighting features or visual changes to existing effects.
- Supporting the WebGL backend or three.js versions other than r187.
- Image-based checks (such as "the sky is not black" measured from pixels). A person reviews the render, so numeric checks plus a screenshot are enough for now.

## Anti-goals

The work has failed, even if it technically runs, if:

- Coexist mode changes what an object does in the game: moves, hides, disables or replaces something the game owns without being asked.
- An agent following the shipped instructions ends with an integration that passes `rig.check()` but looks broken to the person reviewing it.
- Take-over requires rewriting the integration that coexist mode produced.

## Constraints

- Three.js r187, `three/webgpu` and `three/tsl` only. Peer dependency stays `0.187.x`.
- WebGPU allows 16 samplers per shader stage. Every material the kit touches must stay within that (see `CLAUDE.md`, "Sampler budget").
- The package ships source from `src/` with no build step, so a git install must work with no `prepare` script.
- The host game keeps control of its camera, animation loop and objects in both modes.
- Public exports need entries in `src/index.js` and `types/index.d.ts`.

## Approaches considered

**A. One switch** — `createDirectedLighting(..., { mode: 'coexist' | 'takeover' })`. Simple to explain, but every module grows two branches, and an existing game cannot move over gradually.

**B. Two entry points** — `addDirectedLighting()` for coexist and `createDirectedLighting()` for take-over. Clear at the call site, but two APIs to document and keep in step, and moving from one to the other is a rewrite.

**C. Coexist as the base, take-over in steps** — chosen. The rig always starts in coexist. A developer (usually an agent) hands pieces over with explicit calls. A new project makes every call up front; an existing game adopts one piece at a time and can stop anywhere. Coexist is safe by construction, take-over is just the full set of adoptions, and it matches the level and actor attach/detach methods already planned in `todo.md`.

Choice of C was proposed by Claude and not objected to. Decided by the user: the `post` option ("let the dev decide"); every `sun` behaviour available as an option the agent sets; and an `overhaul` option that makes the kit the project's de facto lighting. Options are what the user called "flags": arguments to `createDirectedLighting`, named the same in the agent guide (Claude's reading; no separate command-line tool).

## Design

### Coexist (what `createDirectedLighting` does by default)

The rig adds, and never removes or replaces:

- **Sky that fits the camera.** Size the dome from the camera's far plane (a fraction of `camera.far`, re-checked when `far` changes) instead of a fixed 5000. Fog, PMREM capture, probe `far` and the dust volume derive from the same radius.
- **`scene.environment`** set to the sky's PMREM texture and kept current when daylight or weather refreshes it, unless the game already set one. Then every material, including ones the game adds later, gets sky reflections with no per-material wiring.
- **The game's lights keep working.** The rig does not set `lightsNode` on materials it does not own, so materials see every light in the scene, kit sun included.
- **Sun shadows on the game's objects.** With no `addLevel` or `addActor` calls, the rig turns on `castShadow` and `receiveShadow` for every opaque, non-transparent mesh in the scene, without merging anything, so a bare install gets shadows and nothing moving is frozen. It records each flag it changed so the before/after toggle can put it back. *(Claude's call: a bare install should look right, and these flags are harmless and reversible.)*
- **Post**, controlled by the `post` option below.
- **World scale.** The kit assumes metres. A `worldScale` option (default 1) scales fog, shadow reach and far plane, CSM splits, dust and contact-shadow sizes together. `rig.check()` warns when the scene's bounding box suggests other units, with the `worldScale` value to try. *(Claude's call.)*

### Renderer and scene settings by `post` mode

*(Claude's call.)* The kit writes only what its mode needs, and remembers the game's original value of everything it writes so `setEnabled(false)` can restore it:

| Setting | `'kit'` | `'node'` | `'none'` |
|---|---|---|---|
| `renderer.toneMapping`, `toneMappingExposure` | kit owns (it renders the frame) | kit owns (its node does the tone mapping) | untouched; kit sun and sky intensities are scaled to the game's current exposure instead |
| `scene.fogNode` | kit sets, unless the game set fog | same | same |
| `scene.environment` | kit sets, unless the game set one | same | same |

### The `sun` option

Decided by the user: all three behaviours are available, and the agent picks per project.

- `'drive'` (default, Claude's call): the kit finds the game's directional light and drives it as its sun (direction and colour from time of day, the kit's shadow setup). The game's ambient and hemisphere lights are dimmed to make room for the kit's sky light. Only if the game has no directional light does the kit add its own. Everything changed is recorded and restored by the before/after toggle.
- `'add'`: the kit always adds its own sun and never touches the game's lights. `rig.check()` warns about a second directional light or a doubled fill light, with the fix (switch to `'drive'`, or dim the named light).
- `'none'`: no kit sun. Sky, environment and post only; the game's lighting stays exactly as it was.

If the game has several directional lights, `'drive'` picks the brightest shadow-casting one and `rig.check()` lists the others. *(Claude's call.)*

### The `overhaul` option

Decided by the user: `createDirectedLighting(..., { overhaul: true })` makes the kit the de facto lighting of the project in one call, for new projects or full conversions. It is a shortcut for the take-over steps, not a separate mode, so it produces the same result as calling them by hand:

- `sun: 'drive'`, `post: 'kit'`
- `adoptLights` on every point and spot light in the scene
- `adoptMaterials` on the whole scene
- `addLevel` on everything static, `addActor` on everything that moves

The kit cannot know what a game moves. Overhaul treats skinned meshes, objects targeted by any animation clip passed in `overhaul: { animations }`, and objects listed in `overhaul: { actors }` as actors, and everything else as level. The agent guide tells the agent to list the game's moving objects in `actors`, and `rig.check()` lists what was classified as level so a person can catch a door that should have been an actor. *(Claude's call.)*

Any option passed alongside `overhaul` (for example `post: 'node'`) overrides the shortcut's value.

### The `post` option

`createDirectedLighting(..., { post })`, decided by the developer:

- `'kit'` (default): the kit renders the frame through its own pipeline. The game calls `rig.render()` instead of `renderer.render()`. Right for most three.js games, which have no post of their own.
- `'node'`: the kit builds its pipeline stages but does not own the frame. `rig.outputNode(sceneColor)` (exact signature left to the builder) returns a node the host inserts into its own `RenderPipeline`. It covers only stages that need nothing but scene colour: bloom, tone mapping, LUT and live grading, vignette and grain. Stages that read the kit's own scene pass (AO, contact shadows, SSR, SSGI, TRAA, motion blur, volumetrics, depth of field) are `'kit'`-only, and the guide says so. *(Claude's call: full parity would mean rewriting the host's scene pass.)*
- `'none'`: lighting only. No post, no `rig.render()`; the game keeps calling `renderer.render()`.

### Levels and actors

Replaces the implicit "everything opaque is static" rule:

- `rig.addLevel(root)` / `rig.removeLevel(root)`: static geometry. Merged into shadow and occlusion proxies; removing a level removes its proxies and restores the originals' flags, so unloading and reloading a room leaves no stale shadows.
- `rig.addActor(object)` / `rig.removeActor(object)`: anything that moves (characters, doors, crates). Casts and receives shadows normally, never merged, gets contact shadows.
- `prepareGLTF` stops registering everything as static. It enables shadows, wires the trace stand-ins and returns what it found; the caller says which roots are levels and which are actors.

### Take over (opt-in steps)

Each step can be called on its own, in any order:

- `rig.adoptLights(lights)`: moves the given point and spot lights into the kit's fixed pools with fading and budgets, instead of leaving them as raw scene lights. *(Claude's calls:)*
  - **Live tracking.** The pool reads each adopted light's position, colour, intensity and visibility every frame, so game code that animates the light (flicker, carried torch, switch) keeps working. The original stays in the scene with intensity forced to zero while adopted; `release` puts it back.
  - **Pool sizes declared up front** in `createDirectedLighting({ pools: { point, spot, spotShadows } })`, defaulting from the quality preset, so adopting mid-game never forces a shader recompile. Adopting more than fit warns with the `pools` value to set.
  - **Shadowed spots are capped** by `spotShadows`, since each costs a sampler in every lit material. `rig.check()` reports the resulting sampler headroom.
- `rig.adoptMaterials(root)`: upgrades materials under `root` to the kit's shaders (layered surfaces, glass, water, foliage), handling each material slot separately and preserving authored PBR maps. Replaces the material-swapping half of today's `prepareGLTF`.
- Levels and actors (above) are part of the same story: a new project calls `addLevel`, `addActor`, `adoptLights` and `adoptMaterials` from the start.

`rig.check()` (below) reports which steps have been taken, so an agent and the person reviewing can see how far an integration went.

### `rig.check()`

Returns `{ ok, items: [{ id, status: 'pass' | 'warn' | 'fail', message, fix }] }`. Every `fix` is a concrete instruction an agent can apply. It covers at least:

- the sky dome fits inside `camera.far`
- `scene.environment` is set
- the game's lights reach the materials (no foreign `lightsNode` hiding them)
- no mesh registered as an actor is also merged into a static proxy
- every material is within the 16-sampler budget (wraps `inspectMaterials`)
- which take-over steps have been taken
- render loop wiring matches the `post` option (for example `post: 'kit'` but `rig.render()` never called)

Warnings and thrown errors elsewhere in the kit follow the same rule: name the problem, the likely cause and the exact fix.

### Agent-facing instructions

- A guide shipped inside the package (in `files`), for example `INTEGRATION.md`, plus an `llms.txt` pointing to it. An agent reading `node_modules/directed-lighting` finds it with no web search.
- Written for an agent: numbered steps, the exact call for each, what it changes in the game, and how to verify it with `rig.check()`.
- The recommended workflow it describes:
  1. Create a git worktree in the host game.
  2. Install the kit, from npm or from GitHub: `npm install github:idnn-productions/directed-lighting#<tag>`. Pin a tag or commit.
  3. Integrate coexist mode and run `rig.check()` until it passes.
  4. Run the game's dev server and send the person the URL to review in the browser, with the before/after toggle.
  5. Offer take-over steps one at a time, reviewing each the same way.
- The README quick start is updated to match.

### Before/after toggle

`rig.setEnabled(false)` (name left to the builder) restores the game's original look on the same camera: kit lights, sky, environment and post off, the game's own lights and materials as they were. The person reviewing flips between the two. A URL parameter or key binding to flip it is left to the integration guide.

### Headless check

`npx directed-lighting check --url <game-url>` today only finds the demo's `window.__directedLighting`. It changes to find any rig: the rig registers itself on a well-known global when a `debug` option (or the URL parameter the guide documents) is on. The command runs `rig.check()`, saves a screenshot and the report, and exits non-zero on any `fail`.

## Verification

- Unit tests for the coexist rules: dome sized from `camera.far`, `scene.environment` set and not overwritten, no `lightsNode` set on foreign materials, actors never merged, `removeLevel` leaves no proxies, every `check()` item reports pass and fail correctly.
- A render test with a plain game-like scene (as in "Why now") driven only through public exports: sky visible with `far = 1000`, the game's point light visibly changes the frame, the moving crate's shadow follows it, a mesh added after setup reflects the sky.
- The demo keeps passing its existing render suite.

## Left to the builder

- Exact sky-radius formula and how the rig notices `camera.far` changes.
- Exact signature of `rig.outputNode` for `post: 'node'`.
- Names for the before/after toggle and the debug global.
- File name and layout of the agent guide and `llms.txt`.
- How `removeLevel` rebuilds the merged proxies (rebuild all, or keep one proxy per level).
- Whether `prepareGLTF` keeps a compatibility path for current callers or changes outright (the package is 0.x, and the demo is the only known caller).
