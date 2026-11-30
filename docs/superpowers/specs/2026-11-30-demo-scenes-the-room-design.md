# Demo scenes: new slate, asset pipeline, and The Room — design

Target: three.js r187, WebGPU. This document covers the first of four scene projects. It records the
whole slate so later projects start from the same decisions, and it fully designs the first build:
the asset pipeline and one scene, **The Room**.

## Intent

The demo's five scenes do not show what the kit can do. All 20 camera views were captured at High on
2026-11-30 and reviewed:

- Every scene is boxes, spheres and a torus knot on a tiled plane running to the horizon. Nothing gives
  scale or a sense of place, so the demo reads as a tech demo (the reel design names that as the thing
  that loses a viewer).
- The same tree, glowing orbs and knot repeat across scenes; three of five share one peach-pink dusk.
- Names promise what the frames do not deliver. "Cathedral of Light" is an open pergola in flat ambient
  with no shafts and no darkness. "Volumetric Fog" shows almost no fog at its default hour.
- Several cameras are broken compositions (a pillar filling half the frame, a black frame with one star,
  softboxes in shot as blown-out white cards).
- No frame holds dark and bright together. There is no interior with a window, so exposure adaptation,
  probes, local reflections, lighting volumes, bounce and IES lights have nowhere to show.

The scene demo is where developers evaluating the kit flip each graphics-menu row and see what it does,
and where the reel's plates come from. The scenes have to look like places in a shipped game, and each
has to make the lighting do visible work.

## Relationship to Lamplighter

`2026-11-30-lamplighter-showpiece-design.md` is a separate project, in progress in another session: a
playable page (`demo/journey.html`) built on the rig, fully procedural, and "the piece people see first".
The two do not replace each other (*designer's reading; check it*):

- Lamplighter is the showpiece. This demo is the lab: one scene at a time, orbit cameras, the F2 panel,
  every menu row.
- Lamplighter stays procedural. Only the scene demo uses authored assets. Lamplighter's line "no asset
  files, in keeping with the rest of `demo/`" stops being true of the rest of `demo/`.
- Lamplighter has no sunlit interior with a window, so The Room does not duplicate a chamber. Wet Night
  will overlap its storm street; decide when that project starts whether it is still wanted.
- **Both projects edit the same checkout.** This one is built in its own git worktree and branch. Files
  both touch: `tests/lighting.test.js`, `README.md`, `CLAUDE.md`, `package.json`. Lamplighter slice 1
  corrects `inspectMaterials` to count probe grids and every cascade; this project relies on that fix
  and does not write its own.

## Decisions made with the user

- The procedural-only rule for the demo is dropped. Scenes use **authored assets**.
- The slate below is approved as pitched.
- The how (asset delivery, scene construction) was left to the designer. Those calls are marked
  *designer's call* and are open to correction.

## The slate (four scenes; each is its own project, built in this order)

Each scene makes one lighting argument, has one hero frame, and has one thing that changes live.

| # | Scene | Replaces | Lighting argument | Live move |
|---|---|---|---|---|
| 1 | **The Room** | Cathedral | Indoor/outdoor: exposure adaptation, bounce, local reflections, lighting volumes, IES practicals | Walk in from the street; scrub afternoon into lamplight |
| 2 | **Wet Night** | Neon Alley | Reflections, bloom, many lights, storm | Rain front arrives, lightning |
| 3 | **Clearing** | Fog Monolith, Grass Field | Volumetrics, foliage, wind, weather, time of day | Noon to dusk to fireflies to stars |
| 4 | **Look-dev Stage** | Materials Atrium, GLB plinth | Materials, subsurface, area lights, path-traced reference | Raster to path-traced wipe |

Notes for later projects (not designed here):

- Wet Night should be sourced from Poly Haven's CC0 *hidden_alley* collection (39 models: facades, fire
  escape, street lamps, roller shutters) before considering Bistro (CC-BY 4.0, FBX, about 2.8M triangles
  in the exterior).
- Clearing: Poly Haven *pine_forest* (16 models) and *verdant_trail* (25 models).
- Sponza as a fifth scene only if a copy with clear terms is found. The Khronos copy carries Crytek's
  CRYENGINE licence; Intel's remake is a 3.7 GB download whose terms were not confirmed.
- `demo/dropin.html` stays plain boxes. Its point is "your content".

## This project: goals

1. An asset pipeline that later scenes reuse without change.
2. The Room, registered as the demo's first (default) scene, replacing Cathedral.
3. The demo host (`demo/main.js`) can run an interior: it applies lighting volumes fully, bakes a probe
   grid, captures local reflection probes, and meters exposure from the rendered frame, per scene.
4. Render tests that measure the scene's lighting argument, not only the absence of errors.

## Non-goals

- The other three scenes.
- Re-cutting the reel. Its shot list (`tools/reel/shots.mjs`, four Cathedral references) is updated to
  point at The Room so the tool still runs, but no new video is rendered.
- Any change to the kit's public API or to `src/rig.js` behaviour. If the host needs something the kit
  cannot do through public exports, stop and raise it.
- An asset optimisation step (KTX2, meshopt). Poly Haven's 1k glTF with JPG textures is used as served.
- A character. Furniture and a door give the scale.
- Sponza, Bistro.

## Anti-goals (a failure even if it works)

- Third-party asset files committed to git, or shipped in the npm package.
- Flat ambient inside the room. If the shadowed wall is not clearly darker than the sun patch, the scene
  has failed regardless of features enabled.
- A light source card visible in frame, or any emitter that clips to a flat white shape.
- A scene that only looks right at one hour or only on Ultra.
- A scene that needs the network at runtime, in tests, or during reel capture after the one-time fetch.
- Changing another scene's look as a side effect of the host changes.

## Constraints

- **Unit tests have no GPU, no network and no assets.** The *demo showcase registry* test
  (`tests/lighting.test.js`) builds and ticks every scene in Node. The Room's `build()` must stay
  synchronous, return non-empty `depthMeshes`, add to `volumetricScene`, and not throw when assets are
  absent. That test's hard-coded expectations change: still five scenes, first id becomes `the-room`,
  `cathedral` is gone.
- **Sampler budget: 16 per stage.** A Poly Haven prop spends 3 (base colour, normal, packed AO/rough/metal)
  on top of DFG, environment, one per sun cascade, one per shadowed spot, and one for the probe grid (a
  probe grid is a scene light sampled by every lit material). With one shadow map and one shadowed spot
  that is 8. Do not add sampled textures to the fog node or the AO context.
- **A probe grid cannot be added or hidden without recompiling every shader.** The Room has exactly one,
  created with the scene and kept for its lifetime. Re-baking its contents does not recompile.
- **The kit bakes bounce once and then only tints it** as the hour moves. See "Bounce follows the hour".
- **The kit's sun is up from 06:00 to 18:00.** Outside that the directional light is a moon with a fixed
  direction taken from the sky's configuration.
- **Shadow-map raymarched god rays need a non-cascaded sun.** With cascades the kit falls back to
  screen-space shafts. The Node registry test cannot see fetched props, so the sampler check
  for them runs in the render test through `window.__directedLighting.inspectMaterials()`.
- **Light counts are fixed at creation.** Practicals come from the existing pools.
- **Frame order.** Merges (`mergeStillShadows`, `mergeStillDepth`) run after scene build, so props must
  be loaded before them or they get no merged shadow and no AO.
- **Self-containment test** scans every `.js`/`.html` in the repo. Fetched files live in a gitignored
  folder; check the scan does not trip on them.
- **Kit-fix render tests** (`tests/render/kitfixes.test.mjs`, `scenes.test.mjs`) measure god rays, ray
  tracing and VXGI on Cathedral. They move to The Room and their thresholds are re-measured there.
- **Licence.** Poly Haven assets are CC0. Poly Haven's public API has its own terms, which were not read
  during design; read them before the manifest helper is written. Credit Poly Haven in the demo and the
  README even though CC0 does not require it.

## Approaches

### Asset delivery

1. **Commit assets to the repo.** Tests work offline. Rejected: the repo is 3 MB and the kit is installed
   straight from GitHub by commit, so every integrator would download the demo's furniture.
2. **Pinned manifest and fetch script.** *Chosen (designer's call).* The repo stays small and captures
   stay repeatable; costs one fetch per machine.
3. **Load from Poly Haven's CDN at runtime.** No setup. Rejected: tests and reel capture would depend on
   a third-party server every run.

### Scene construction

1. **A whole authored environment.** Rejected: nothing CC0 exists at room scale, and an authored layout
   fixes where light can enter.
2. **Code-built shell, authored surfaces and props.** *Chosen (designer's call).* Walls, window and door
   are built in code so the openings are placed for the light. Poly Haven supplies wall and floor
   materials and every prop.

### Where The Room runs

1. **Its own page on the rig**, like `demo/walk.html`. The rig already wires volumes, probes, reflection
   probes and the meter. Rejected: the scene would sit outside the scene tabs, the F2 panel and the reel
   tooling, and the main demo would still have no interior.
2. **A scene in the main demo, with the host extended.** *Chosen (designer's call).* More host work, but
   every later scene benefits.

## Asset pipeline

- `demo/assets.manifest.json` (committed): one entry per asset with Poly Haven id, type (model, texture),
  resolution, and for each file its URL on `dl.polyhaven.org`, byte size and MD5. Poly Haven's
  `/files/<id>` API returns exactly these three values per file.
- `npm run assets`: downloads every file in the manifest into a gitignored folder that Vite serves and
  that `build:demo` copies into `dist-demo` (`demo/public/assets/` fits Vite's defaults). It verifies
  size and MD5, skips files already present and correct, and exits non-zero naming the file on any
  mismatch. Fetching needs only the direct URLs, never the API.
- `dev`, `build:demo` and `test:render` run the fetch first. It is a no-op when the cache is complete.
- A small helper to add an asset to the manifest from its Poly Haven id is useful but optional.
- `demo/ASSETS.md` (committed): the asset list with source links and licence, generated from or checked
  against the manifest.
- In the browser, a missing asset is a visible, loud failure in the demo's status line that says to run
  `npm run assets`. It is never a silently empty room.
- Budget for The Room: at most 60 MB fetched, at 1k. Eight candidate props measured during design total
  24 MB. `brass_candleholders` alone is 9.5 MB across 14 files; prefer lighter brass.

## The Room

### The place

A ground-floor study in an old thick-walled building, about 5 m by 7 m with a 3.4 m ceiling. One tall
window on a long wall, with mullions, set in a deep reveal. A door at one short end, standing ajar onto a
sunlit cobbled lane. The lane is real geometry: a facing wall and ground, lit by the kit's own sky, so
time of day and weather work through the window. No HDRI backdrop.

### Lighting design

- **Key: the sun through the window.** Default hour about 16:30, low enough that the patch lands on the
  floor and climbs the side of the desk. The mullions pattern the patch. Dust makes the shaft visible.
- **Fill: bounce only.** No invisible fill lights. The warm patch on the floorboards lights the ceiling
  and the shadowed wall. This is the scene's argument: with bounce off, the room goes dead.
- **Sky light must not leak.** Image-based sky light has no occlusion, which is what flattens the current
  interiors. The cut is **fixed on the room's surfaces, not keyed on where the camera is** (*designer's
  call, after review*): interior materials carry a low environment intensity (the walk demo uses 0.22),
  take diffuse ambient from the probe grid and AO, and the named reflective props take their specular
  from the room's local reflection probe. A camera-keyed cut would leave the room flat in the
  `threshold` frame, where the camera stands outside. The rig's method (writing
  `scene.environmentIntensity`) does not work in this host, whose materials carry their own `envMap`.
- **The scene has its own sky, day keys, moon and shadow reach** (*designer's call, after review*), set
  through the existing public options of `createSky` and `createDaylight`. The kit's stock values are
  not changed. Reasons: the stock daytime sky is peach at every hour, so the warm-sun-against-cool-sky
  contrast does not exist on it (it is also why three current scenes share one look); the stock moon is
  warm and sits on the opposite side from the afternoon sun; the stock shadow reach is tuned for 70 to
  200 m exteriors, about 14 cm per texel on Low, which cannot draw mullions. The Room uses a cool daytime
  sky, a warm low sun, a cool moon placed to shine through the window, and **one shadow map with a reach
  sized to the room and lane on every preset**. One map also makes shadow-map raymarched god rays
  available; whether the dust shaft uses them or the fog volume alone is decided by looking at both.
- **Depth staging.** Alternate bright and dark planes from the camera back: dark foreground, bright
  window patch, dark mid-room, bright blade of daylight from the door at the far end.
- **Practicals.** A desk lamp with an IES profile, warm, pooling on the desk. By day it barely reads; by
  dusk it is the key. An oil lamp as a second, flickering practical at night.
- **Colour.** Day: warm sun against cool sky light on the window reveal. Night: the inverse, warm lamp
  against cool moonlight through the window.
- **Contrast.** By day, roughly 8:1 between the sun patch and the shadowed wall, with shadows lifted,
  not crushed. At interior exposure the lane sits two to three stops over, bright but holding texture.
- **Surfaces chosen to show light.** Brass (highlights and the local reflection of the window), glass (the
  oil lamp chimney), a marble bust standing in the window light (subsurface at the terminator), worn
  floorboards (a glossy streak in the sun patch), matte plaster (carries the bounce gradient), a leather
  armchair (broad soft highlight), book spines (colour accents).

### Cameras (at least four are required; five are designed)

| Key | Frame | What it proves |
|---|---|---|
| `threshold` | From the lane through the open door: bright exterior around a dark interior, the shaft visible inside | Exposure range; start of the walk |
| `shaft` | Inside, three-quarter view across the desk to the window. The hero frame and thumbnail | Sun, mullion shadows, dust, bust |
| `desk` | Close on the desk: brass, glass, lamp pool, window reflected in brass | Local reflections, materials, IES |
| `bounce` | From the window looking back into the room; door blade at the far end | Bounce with no direct light in frame |
| `lamplight` | The `shaft` framing at about 21:30 | Practicals as key, moonlight |

### Live moves

- **The walk.** The existing tour controller glides `threshold` to `shaft`; exposure adapts on the way in
  and back out.
- **Time scrub.** The patch crawls across the floor and up the wall, turns orange, and the lamp takes
  over.

### Kit features the scene uses

Sun shadows through the window (cascades), contact shadows under props, AO in corners, a fog volume
confined to the room plus god rays, a baked probe grid for bounce, a parallax-corrected local reflection
probe sized to the room, an interior lighting volume, frame-metered exposure, an IES spot, the lamp pool,
the subsurface and glass materials, and path-tracer stand-ins on every prop so the reference wipe works.

**Bounce at the default preset comes from the baked probe grid** (designer's call). SSGI is off at High
and VXGI is a menu row; both stay optional additions on top. The probe grid works on every preset. The
grid covers the room's interior only, so probes standing in the lane do not leak daylight through walls.

### Bounce follows the hour

A grid baked at 16:30 keeps the ceiling glow above where the patch was while the visible patch crawls
away, shows no lamp bounce at night, and leaves brass reflecting a daylit window. The time scrub is a
headline move and "only looks right at one hour" is an anti-goal, so (*designer's call, after review*):

- The host re-bakes the probe grid and re-captures the reflection probe when the hour has moved by more
  than a set amount since the last bake and has stopped changing. The bake is progressive, spread over
  frames. Between bakes the kit's existing tint carries the level.
- During a running day cycle (`?day=`) the same rule applies with a rate limit, so the bounce trails the
  sun by a bounded amount.
- The tour's hour sweep is off for The Room. The walk is about exposure, not time.
- A visible convergence of a second or so after a scrub is acceptable. A hitch is not.

### Assets (all confirmed present in Poly Haven's catalogue on 2026-11-30)

Candidates, final dressing left to the builder: `metal_office_desk` or `WoodenTable_01`,
`desk_lamp_arm_01`, `ArmChair_01`, `wooden_bookshelf_worn`, `book_encyclopedia_set_01`,
`decorative_book_set_01`, `marble_bust_01`, `brass_vase_01`, `brass_goblets`, `vintage_oil_lamp`,
`wall_clock`, `ornate_mirror_01`, `fancy_picture_frame_01`, `GothicCabinet_01`. Textures:
`painted_plaster_wall`, `wood_floor_worn` or `herringbone_parquet`, `cobblestone_01`, a brick for the lane
wall. Poly Haven has no window, curtain or rug models; the window is built in code.

## Demo host changes (`demo/main.js`)

The rig (`src/rig.js`) already does all of this and is the reference for each. The demo host gains the
same behaviour through public exports, opt-in per scene, so the other four scenes are unchanged.

- **Asset readiness.** A scene may return a promise for its assets. The host waits for it before the
  shadow and depth merges.
- **Per-scene sky and daylight.** A scene's META may carry its own sky atmosphere (including the moon),
  day keys, sun heading and shadow configuration. The host passes them to `createSky` and
  `createDaylight`. A menu row the user sets explicitly (for example `?g.cascades=`) still wins.
- **Lighting volumes.** Today the host reads only `exposure` and the zone name from `built.volumes`. It
  also applies the volume's fog scale and indirect tint. The sky-light cut is not done here (see
  "Sky light must not leak"). Nothing in the kit consumes a volume's `ambientScale`; do not rely on it.
- **Probe grid.** A scene may declare one probe grid; the host bakes it after assets are ready and
  re-bakes it as described in "Bounce follows the hour".
- **Local reflection probes.** A scene may declare them; the host captures after assets are ready,
  re-captures with the probe grid, and binds only the objects the scene names. It does not switch the
  scene environment between probes (the rig does, abruptly).
- **Tour.** A scene's META may turn the tour's hour sweep off.
- **Frame-metered exposure.** A scene may ask for the GPU exposure meter (`createPost` already takes an
  `exposureMeter` option). When it does, auto-exposure is on by default for that scene, driven by the
  meter through `daylight.setAdaptation`, and falls back to the existing sky estimate where the meter is
  unsupported. A camera preset change counts as a camera cut.

## Scene swap

- Register `the-room` first in `demo/scenes/index.js`; remove `cathedral` and delete `cathedralWow.js`.
- Update the registry test, `scenes.test.mjs`, `kitfixes.test.mjs`, the reel shot list, the README's
  "5-scene" line, and CLAUDE.md's notes on the registry test and demo assets ("all procedural" is no
  longer true).

## Success criteria (measured in `npm run test:render` at 960x600 with `?still=1`)

1. The Room loads with no console errors on low, medium, high and ultra, and
   `inspectMaterials()` reports every material within 16 samplers.
2. **Contrast.** On `shaft` at High, the mean luminance of the sun-patch region is at least four times
   that of the shadowed-wall region.
3. **Bounce.** On `bounce` at High, the frame with the probe grid applied is measurably brighter in the
   shadowed-wall region than the same frame without it.
4. **Sky light does not leak.** On `bounce` and on `threshold`, the interior sky-light cut on versus off
   changes the room's interior region, and off is brighter.
5. **Exposure adapts.** Exposure gain settled on `threshold` differs from gain settled on `bounce`, in the
   direction of darker outside, brighter inside.
6. **Day to night.** `lamplight` is not black, and its brightest region is at the desk, not the window.
7. **Bounce follows the hour.** After moving from the default hour to `lamplight` and letting the re-bake
   settle, the ceiling above the afternoon sun patch is darker than the ceiling above the desk lamp.
8. **Mullions on Low.** On `shaft` at Low, the sun patch shows the mullion pattern: luminance along a
   line across the patch alternates between lit and shadowed.
9. `npm test` passes with no assets present and no network.

**How luminance is measured.** The harness reads display-encoded 0 to 255 luma after tone mapping. Ratios
are taken on linearised values (sRGB decoded), so criterion 2's "four times" agrees with the 8:1 design
contrast and does not demand crushed shadows. Criteria 2, 3, 4, 6, 7 and 8 run with metered exposure
off and a fixed exposure, because the meter would cancel the differences being measured. Criterion 5 is
the one that runs with it on.

Region rectangles and exact thresholds beyond those stated are set by measurement during the build and
recorded in the test.

## Left to the builder

- Final prop choice, placement and dressing within the candidate list and the weight budget.
- The shape of the new optional fields on the scene contract and the scene META.
- How `build()` behaves with no assets in Node (injected loader, guarded fetch, or similar).
- Triangle budget: check with `audit()`; swap out any prop that makes Medium miss its frame time.
- Fog volume density, probe grid resolution, reflection probe size, lamp intensities, exact default hour.
- The Room's day keys, sky colours and moon placement, within the colour design above.
- Re-bake thresholds, rate limit and batch size, within "a convergence is fine, a hitch is not".
- Whether the lane needs a few *hidden_alley* props to read as a street.
