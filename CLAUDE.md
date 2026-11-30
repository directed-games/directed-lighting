# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`directed-lighting` is a standalone WebGPU lighting / atmosphere / post-processing / TSL shader library for Three.js **r187** (`three@0.187.x`). It is plain ES-module JavaScript shipped as source: `package.json` `exports` point directly at `src/*.js`, there is no library build step, and `types/index.d.ts` is hand-maintained.

## Commands

```sh
npm test                                  # vitest run (unit tests in tests/*.test.js, no GPU; rig tests in tests/dropin.test.js)
npx vitest run -t "builds a 3D grading"   # single unit test by name substring
npx vitest                                # watch mode
npm run test:render                       # render tests in headless Chrome + WebGPU: every demo scene, plus the drop-in page
node --test --test-name-pattern="fog-monolith" tests/render/   # single render case
npm run assets                            # fetch the demo's pinned Poly Haven assets into demo/public/assets/ (no-op when complete)
npm run dev                               # demo at http://127.0.0.1:8785/ (Vite root is demo/)
npm run build:demo                        # demo -> dist-demo/ (gitignored)
```

There is no linter, formatter, or type-check script.

### What the tests do and don't cover

The unit tests run in Node with no GPU. They build TSL node graphs, materials, pools, and LUTs and assert on structure and uniform values, but **nothing is ever rendered**. `createPost` can be built there with a stub renderer (`{ contextNode: null }`), so pipeline structure is unit-testable.

Shader compile failures and WebGPU validation errors only show up in `npm run test:render` (`tests/render/scenes.test.mjs` for the demo scenes, `tests/render/dropin.test.mjs` for the kit dropped into a plain game scene through public exports (`demo/dropin.html`); `node:test` + `playwright-core` driving the installed Google Chrome, shared setup in `tests/render/harness.mjs`). It starts its own Vite server, loads each scene and preset, and fails on any console error, uncaught exception, failed request, or three.js "deprecated" / "has been removed" warning. `meanLuma(page)` in `harness.mjs` reads the presented frame back for coarse brightness assertions. Run it after any change to shaders, materials, lights, or the post pipeline, and add a case when adding a scene or a pipeline branch. It checks for errors, not for correct pixels; look at the demo for that.

Two tests act as structural guards:
- *self-containment* scans every `.js`/`.html` under the repo (except `node_modules`, `dist-demo`) and fails on any relative import that resolves outside the package root.
- *demo showcase registry* builds and ticks every scene in `demo/scenes/index.js` against a fake `sky`, and hard-codes `SCENES.length === 5`, the first scene id (`the-room`), at least 4 cameras per scene, and non-empty `depthMeshes` and `volumetricScene`.

### Checking visuals in the demo

- `?still=1` freezes the TSL `time` node for repeatable captures; `?scene=<id>`, `?time=<hour>`, `?weather=<name>`, `?quality=low|medium|high|ultra`, `?pt` (path tracer) select state.
- `?g.<key>=<optionId>` overrides one row of the `SETTINGS` table, where `optionId` is the slugged option label (`?g.ssgi=half-resolution`). Also `?scale=`, `?fsr=0`, `?rcas=1`, `?sharp=`, `?tone=`, `?res=`, `?day=<minutes per cycle>`, `?vxgi=<bounce strength>` (live, with VXGI on; same value as `post.vxgiIntensity`).
- `window.__directedLighting` exposes `ctx`, `renderer`, `scene`, `sky`, `daylight`, `weather`, `post`, `mirror`, `ui`, and `audit()`, which returns a JSON snapshot of renderer, lights, shadow, post, and last-frame draw-call state.
- It also has `sceneId`, `sceneApi`, `cameras`, `defaultHour`, `camera`, `controls`, `bounce` (the re-bake scheduler: `bakes`, `baking`, `bakedHour`; `null` without a probe grid), `inspectMaterials(opts)`, `autoExposure`, `autoScaler`, `debugViews`, `storm`, `flashlight`, `tour`, `sunScrubber`, `warmup`, `applyLook`, `exportLook`, `setDebugView`, `setPathTracing`, `setRayTracing`, `bakeLightmap`, `loadHDRFile`, `resetCustomHDR`, and getters `traced`, `raytracer`, `lightmapper`.
- `?bounce=0` skips baking a scene's probe grid (the grid stays, unbaked); `?meter=0` turns off a scene's frame-metered exposure (`exposureMeter`).
- `node tools/capture-scene.mjs <sceneId> <outDir> [--presets low,high] [--hours 16.5,21.5] [--cameras a,b] [--query q] [--tag name] [--view name=x,y,z:tx,ty,tz] [--eval js]` shoots every camera at 1280x720 with the UI hidden through the render-test harness (`?still=1`, waits for a bounce re-bake) and tiles a contact sheet per preset with ffmpeg.

## Architecture

### Rig: coexist by default, take over in steps (`src/rig.js`)

`createDirectedLighting` is the drop-in entry for other people's games; `INTEGRATION.md` (shipped in the package, with `llms.txt`) is the agent-facing guide to it. Keep that guide, `types/index.d.ts` and the code in step when changing the rig. Rules the rig relies on:

- **Ledger (`src/ledger.js`).** Every write to a game-owned object or setting (scene environment and fog, game lights, shadow flags, material slots, renderer tone mapping and exposure, mip bias) goes through `rig.ledger.set` or `ledger.add({ apply, revert, target })`, never a direct assignment. `setEnabled(false)` is `ledger.revert()` plus hiding `rig.owned`; `setEnabled(true)` reapplies. A direct write is a before/after toggle bug. `ledger.forget(target)` drops records for unloaded objects.
- **`rig.owned`.** Every object the kit added to the scene (sky, sun, pools, proxies, contact shadows). Coexist passes (auto shadows, fill dimming, late sun search, overhaul, `check()`) skip owned objects; anything the kit adds after creation must be added with `rig.own(object)`.
- **Coexist.** The rig never sets `lightsNode` or `envMap` on the game's materials (the sky arrives through `scene.environment`), never writes `camera.far` (the dome fits inside it), and respects a game `scene.environment` or fog (`rig.respected`). Options: `sun: 'drive'|'add'|'none'`, `post: 'kit'|'node'|'none'`, `overhaul`, `worldScale`, `pools`, `environment`, `autoShadows`, `fillScale`, `debug`.
- **Levels and actors (`src/levels.js`).** Only `rig.addLevel(root)` merges into shadow/depth proxies; `removeLevel` disposes them and restores flags; actors are never merged and get contact-shadow footprints. `prepareGLTF` no longer registers static meshes or swaps materials under a rig: it sets shadow flags, trace stand-ins and lists `detected` slots. Material swaps are `rig.adoptMaterials` (`src/adopt.js`).
- **Take-over (`src/adopt.js`).** `adoptLights` zeroes each game light through a ledger entry and drives a fixed pool slot from it live; pool sizes come from the `pools` option at creation. `overhaul` runs adoptMaterials, adoptLights, addActor, addLevel (in that order) at creation and on each later `rig.prepareGLTF` root.
- **`rig.check()` (`src/check.js`).** Read-only: it must never write to the scene, game objects or ledger. Each item is `{ id, status, message, fix }`, and `fix` must be an instruction an agent can apply as written that clears the item. A new item needs its id in `CheckId` in `types/index.d.ts` and a line in `INTEGRATION.md` Troubleshooting. `debug: true` or `?dl-debug=1` publishes the rig on `globalThis.__directedLighting` for `npx directed-lighting check`.

### Shared uniform context (`src/context.js`)

`createLightingContext()` returns a bag of TSL `uniform()` nodes (`bakedLight`, `surface`, `hourly`, `mip`, `wind`, `sun`, `fade`, `probeTint`, `liveGrade`). Every factory takes an optional `context` and falls back to the module-level `defaultContext`. Modules communicate by writing and reading these uniforms rather than calling each other, which is what lets time of day, weather, grading, and wind change with no shader recompiles.

When adding a function that reads or writes shared state, accept `{ context: ctx = defaultContext }` and thread it through; a call that silently uses `defaultContext` breaks multi-context apps (the *context isolation* test covers this). The demo always passes an explicit `ctx`.

### Module conventions

- Each module exports an UPPERCASE defaults table (`POST`, `DAY`, `ATMOSPHERE`, `WEATHER`, `REFLECT`, `VOLUMETRICS`, ...) plus `create*` factories that take a `config` override merged over it, and return a plain controller object (`update`/`render`/`dispose`, live uniforms).
- Import only from `three/webgpu`, `three/tsl`, and `three/addons/...`, never bare `three`.
- Option keys are mostly British `colour`; a few APIs that mirror Three.js names use `color` (`scatterColor`, `attenuationColor`, `createColorGradeUniforms`). Check the existing signature before adding an option.
- A new public export needs four edits: the module, `src/index.js`, `types/index.d.ts`, and (for a new file) a subpath in `package.json` `exports`. Shader exports also go through `src/shaders/index.js`.
- Light counts are fixed at creation: point lights (`lamps.js`) and spot lights (`areaLights.js`) are pools whose controllers fade the nearest sources in and out, because adding or removing a light at runtime forces shader recompiles.

### Quality object

`QUALITY_PRESETS` (`src/quality.js`) is the single feature-gating input. `withSettings(preset, query)` applies `?g.*` overrides and returns `{ quality, changed }`; that `quality` object is then passed to `createSky`, `createPost`, `createReflection`, `createDust`, and the material factories. Feature values are `false` or a config object (`ao: { scale, samples, ... }`), so code tests truthiness then reads fields. `SETTINGS` is the declarative table behind both the URL overrides and the F2 panel in `controls.js`; a new toggle needs a preset value in each preset and a `SETTINGS` row.

Pipeline-shape settings are applied by rewriting the URL and reloading. Only uniform-backed values (grading, exposure, bloom gain, sharpness, VXGI bounce strength, hour, weather, wind) change live.

### Frame composition (`demo/main.js` is the reference wiring)

Order matters: `createRenderer` → `createSky` (dome drawn after other opaques at `renderOrder` 1000, fog node, sun `DirectionalLight` with optional CSM, PMREM env) → scene build → `mergeStillShadows` / `mergeStillDepth` → `createReflection` → `createPost` → `createDaylight` → `createWeather` → `createWarmup`.

Per frame: `daylight.update(dt)` → `weather.update(hour)` → `sky.follow(target)` → scene `update` → `contact.commit()` → `post.render()` → `warmup.step()`.

With a `probeGrid` (The Room), startup after `createWeather` is: `sky.environment(true)` → URL look → scene `update(0, 1e3, …)` (practicals snap to the hour) → `bounce.force(hour)`; per frame, `bounce.update` runs after scene `update` and before `contact.commit()`, so a bake never captures last frame's lights.

`createDaylight` is the main writer of the context: it interpolates `DAY.keys` and pushes sky colours, sun/moon direction, fog density, exposure, baked-light scale, probe tint, hourly LUT weights, and bloom. It captures `renderer.toneMappingExposure` as its base, so it must be created after `createPost`, which sets that value. It owns exposure from then on: apply extra gains through `daylight.setExposure()` (manual) or `daylight.setAdaptation()` (per-frame auto-exposure), never by multiplying `renderer.toneMappingExposure`, which compounds every frame.

### Post pipeline (`src/post.js`)

`createPost` builds one `THREE.RenderPipeline` node graph, fixed at creation from `quality`. The stage order is documented in the file header. Points that are easy to break:

- MRT attachments on the scene pass are added conditionally (`velocity`, `reflect`, `normal`, `diffuseColor`, `metalrough`); a stage that needs a new G-buffer channel must add it to that `mrt({...})` block.
- AO and sun-shadow terms (GTAO, contact shadows, ray-traced AO and shadow) are pushed onto two lists and applied by **one** context node (`installLightingContext`, exposed as `post.lightingTerms`). Never wrap `scenePass.contextNode` in another `builtinAOContext` / `builtinShadowContext`: three flattens nested contexts with an object spread, so a second `getAO` or `getShadow` replaces the first instead of multiplying with it. A late tracer goes through `post.setRayTracing()`.
- GTAO and contact shadows run on a separate **depth/normal prepass scene** (the `occlusion` option, built by `mergeStillDepth`), not the main scene, and are injected back through `scenePass.contextNode`. Geometry missing from that scene gets no AO. GTAO is skipped when SSGI is on (SSGI has its own occlusion term); the prepass stays if contact shadows need it. VXGI keeps GTAO and only uses its own voxel AO when GTAO is not running; its bounce is composited as `albedo × irradiance ÷ π`.
- `SSRNode` returns reflected radiance with the ray **hit distance** in alpha, not an opacity; it is added to the colour, never used as a blend factor. Its colour input must be a texture node (`convertToTexture`).
- `post.render()` writes `ctx.fade.eye` (camera world position) and, under TRAA only, advances `ctx.fade.frame`; `fadeMask` in `shaders/foliage.js` depends on both.
- The scene pass can write six half-float targets (48 bytes per sample). `createRenderer` raises `maxColorAttachmentBytesPerSample` to 64 for this; WebGPU's default is 32.
- Everything before the upscale runs at `upscale.scale`; nodes are wrapped with `rtt(..., { resolutionScale })` and `applyMipBias` installs a global `log2(scale)` texture bias. Custom TSL texture reads should apply `.bias(ctx.mip.bias)`.
- `displayOf()` (tone map → blended hourly 3D LUTs → custom `.cube` LUT → live grade → vignette) is shared with `pathtraced.js` so both renderers grade identically. Change coloration there, not in one renderer.

### Per-material side channels (`userData`)

Node materials opt into secondary renderers through `material.userData`:

- `userData.reflect` — a vec4 node from `groundReflect()`, written to the `reflect` MRT target to mask and weight the planar reflection (`reflect.js`).
- `userData.trace` — a plain descriptor (`{ map, normalMap, color, emissive, roughness, ... }`) that `pathtraced.js` uses as a stand-in, since the path tracer cannot evaluate TSL node materials. `false` excludes the mesh. Every material factory in `src/shaders/` sets one; new factories should too.

`lightSets = { still, dynamic, far }` is the convention for passing `lights([...])` nodes into material factories: `still` for baked-hybrid surfaces (`applyBakedLight`), `dynamic` for fully live materials, `far` for distant geometry (`applyFarLight`).

Shadow proxies from `mergeStillShadows` / `mergeInstanceShadows` live on layer `SHADOW_ONLY` (3), visible only to shadow cameras. Merging turns `castShadow` off on the originals, so every shadow-casting light must see that layer: the merge enables it on the sun and on shadow-casting lights already under `root`, `createSpotLightPool` enables it at creation, and any other light added later needs `enableShadowLayer(light)`.

### Sampler budget

WebGPU allows 16 samplers per shader stage, the adapter does not offer more, and three.js r187 gives every filterable texture its own sampler (the 48 sampled-texture limit `createRenderer` requests does not help). A lit material already spends: its own maps, the DFG lookup (1), the environment map (1), one per sun cascade, one per shadow-casting spot, one per spot cookie, and two for LTC area lights. A two-layer `createLayeredSurfaceMaterial` stacks each matching pair of layer maps (albedo, normal, ORMH) into one array texture read with `.depth(layer)`, so it spends three samplers on its layers, not six: under two cascades, two shadowed spots with a cookie, and an area light it sits at 13. A pair is only stacked when the array would sample exactly as the originals do: layers that differ in size, format, colour space, wrapping, filters or mip generation, that carry a hand-built mip chain, whose image is not loaded yet, or (for image sources) that have any alpha below 255 are read separately and fall back towards six, which is exactly 16 in that configuration and over it with a third cascade; `material.userData.stacked` shows which maps were stacked. `stackTextures` (data, canvas, image) and `stackCompressedTextures` build such arrays for custom materials. Textures with nearest filtering are read with `textureLoad` and cost no sampler, which is why the packed AO/contact texture in `post.js` is nearest-filtered. Do not add a sampled texture to `scene.fogNode` or to the AO context: it would land in every material.

### Coupling to Three.js r187 internals

The peer dependency is pinned to `0.187.x` because several pieces reach into private API. Re-verify these on any Three.js upgrade:

- `probeTint.js` wraps `LightProbeGrid.prototype._lightNode.prototype.setup` and reads `_intensity` (installed as an import side effect).
- The TRAA sub-native fix in `post.js` overrides `setViewOffset` / `updateBefore` and touches `_historyRenderTarget` and `_previousDepthNode`.
- `volumetrics.js` wraps `GodraysNode`, which only marches the shadow map: the wrapper's `update()` (called from `post.render()`) is what makes the rays follow the sun's colour, intensity and `sunShown`. It cannot be used with a CSM sun; `createPost` falls back to screen-space shafts when `sun.shadow.shadowNode` is set. `depthAwareBlur(input, depth, direction, camera)` is one 5-tap pass along a texel step, and it and `depthAwareBlend` call `.sample()` / `textureSize()` on their inputs, so every input must be a texture node (`rtt`), never an expression.
- The demo host sets `stencilBuffer = true` on each reflection probe's render target (`demo/main.js`) so the capture gets its own render context: r187 keys render contexts by attachment layout and render objects by camera count, so without it every switch between probe-grid bake and reflection capture rebuilds all materials (~100 ms). Guarded by the "re-baking does not hitch" render test.

`three-gpu-pathtracer` and `three-mesh-bvh` are optional peers, loaded only through the dynamic `import()` inside `createPathTraced`. Keep that import dynamic.

### Demo scenes (`demo/scenes/`)

Each scene module exports a `*_META` object (`id`, `name`, `tagline`, `defaultHour`, `defaultWeather`, `cameras`) and a `build({ scene, volumetricScene, sky, env, quality, ctx, extraLights, assets })` function, registered in `demo/scenes/index.js`. `build` returns the contract `main.js` consumes: `stillMeshes`, `depthMeshes`, `glowingMeshes`, `mirrorMoving`, `mirrorLamps`, `mirrorSpots`, `mirrorPlane`, `volumes`, `onAreaLightToggle`, `onSpotLightToggle`, and `update(t, dt, camera, contactGroup)`.

Optional fields, all opt-in so the other scenes are unchanged (`demo/host/sceneOptions.js` resolves the META ones):
- META `quality` (merged under the URL's `?g.` settings), `sky` (spread into `createSky`'s options: `atmosphere`, `shadowConfig`), `daylight` (spread into `createDaylight`: `config`, `sunToward`), `tourSweep: false` (no hour sweep in the tour).
- `build` result `ready`: a promise the host awaits before `mergeStillShadows` / `mergeStillDepth`; it resolves once the scene's assets are loaded and their meshes pushed onto `stillMeshes` / `depthMeshes`, and rejects (with `AssetMissingError`) on any load failure, which the status line shows. `api`: scene-specific controls, published as `window.__directedLighting.sceneApi` (The Room: `setSkyCut(on)`).
- META `exposureMeter` (`true` or options for `createPost`'s frame meter; the F2 auto-exposure checkbox drives it) and `volumeEffects: true` (the host applies a lighting-volume sample's fog scale and indirect tint).
- `build` result `probeGrid` (one grid the host bakes at startup and re-bakes as the hour moves, `demo/host/bounce.js`), `reflectionProbes` (`[{ probe, objects }]`, re-captured and rebound after each bake), `bakeHidden()` (objects hidden while baking and capturing).

Demo assets: `the-room` (`theRoom.js`, numbers in `theRoomLayout.js`) uses Poly Haven CC0 models and textures, pinned with URL, size and MD5 in `demo/assets.manifest.json` and fetched by `npm run assets` (`tools/assets/fetch.mjs`) into the gitignored `demo/public/assets/`; `demo/assets.js` loads them by id and `demo/ASSETS.md` lists them. No asset file is committed. `build()` takes the loader as `assets`; without it (unit tests in Node) The Room builds its shell in flat colours with no props. The other scenes are procedural (`demo/textures.js`, `demo/tree.js`). `tests/render/room.test.mjs` measures The Room on regions read from `ROOM_CAMERAS`, with fixed thresholds: no errors and the sampler budget on Low and Ultra, sun patch ≥ 4x the shadowed wall, sky cut off/on ≥ 1.5, bounce with/without the grid ≥ 1.2, exposure gain lower at `threshold` than at `bounce`, no re-bake frame over 50 ms, and a missing asset failing with the fix.

`courtyard.js` and `observatory.js` exist but are not registered in `index.js` and are not referenced anywhere else.
