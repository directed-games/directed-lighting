# Kit fixes before the showpiece — short design

Four features in the graphics menu do not work as labelled. They are fixed first so the playable
showpiece (a separate design, next) can rely on them. Target: three.js r187, WebGPU.

## Intent

The showpiece is aimed at developers evaluating the kit and at the three.js community. Every row in the
options menu has to do what it says when someone flips it. Today four do not:

| Menu row | Symptom |
|---|---|
| God rays, shadow-map raymarched | TSL error `blendNode.sample is not a function`, black frame |
| Hybrid BVH ray tracing | No visible change on any preset that has GTAO or contact shadows |
| Voxel GI (VXGI) | Frame washes out towards white |
| Ultra preset on a two-layer surface | 17 fragment samplers, pipeline fails validation (limit 16) |

## Goals

- Each of the four rows renders correctly on the demo scenes, with a render test that measures it.
- No change to the public API shape beyond one new helper export (`stackTextures`).

## Non-goals

- Ray-traced shadows replacing the shadow map. They stay multiplied on top of it.
- Raymarched god rays from a cascaded sun. `GodraysNode` still needs a non-CSM light; the screen-space
  fallback stays.
- Moving VXGI into per-material lighting (`builtinGIContext`).
- Any showpiece code.

## Anti-goals

- A fix that changes another menu row's behaviour as a side effect.
- A sampled texture added to the scene-pass context or `scene.fogNode` (it lands in every material).

## Causes (measured 2026-11-30, headless Chrome, 960×600, High preset, `?still=1&fsr=0`)

**God rays** — `createGodraysEffect` (`src/volumetrics.js:142`) is miswired against the r187 helpers:
- `depthAwareBlur(input, depth, direction, camera, sharpness, radius)` is called as
  `(gr, depthNode, camera, { edgeRadius, edgeStrength })`: the camera is in the direction slot and an
  options object in the camera slot.
- `depthAwareBlend(base, blend, depth, camera, options)` calls `textureSize(base)`, `base.sample()` and
  `blend.sample()`. It is given `colourNode` (an expression after earlier stages) and
  `blurred.mul(strength)` (a math node). Neither is a texture node.

**Ray tracing** — `createPost` (`src/post.js:421`) installs the tracer with
`raytracing.createContextNode({ sun, baseContext: scenePass.contextNode })`, which nests the existing
GTAO/contact context inside the tracer's. three flattens nested contexts with
`mergeContext = { ...outer, ...inner }` (`ContextNode.getFlowContextData`), so the inner `getAO` and
`getShadow` replace the tracer's instead of composing with them.
Evidence, mean absolute luma difference on vs off (noise floor 0.28):

| | gallery | fog-monolith |
|---|---|---|
| High as shipped | 0.29 | 0.23 |
| High with `g.ao=off&g.contact=off` | 3.80 | 0.77 |
| …and AO radius 60, intensity 1 | 23.3 | 2.67 |

**VXGI** — `src/post.js:482` composites `albedo × vxGI`. `VXGINode.getGINode()` is irradiance
(`radiance × giIntensity × π`), so the Lambert `1/π` is missing; presets add `intensity` 1.2 / 1.35.
The bounce is also added over sky and baked ambient that are already in the frame, and GTAO is
disabled whenever VXGI is on. Evidence, gallery mean luma: off 158, on 205, GI ÷ π 178, GI = 0 159.

**Sampler overflow** — `createLayeredSurfaceMaterial` (`src/shaders/surface.js:237`) reads albedo,
normal and ORMH for layer A and layer B as six textures. Under two cascades the material sits at
exactly 16 samplers; Ultra's third cascade makes 17. `stackCompressedTextures` exists in the same file
but nothing calls it, and it only accepts compressed textures.

## Approaches considered and picked

| Fix | Picked | Rejected, and why |
|---|---|---|
| God rays | Rewire to the helpers' real signatures | None: there is one correct call shape |
| Ray tracing | One combined hook built in `createPost` | Tracer replaces GTAO/contact when on: flips two other menu rows silently |
| VXGI | Fix the post composite in place | `builtinGIContext` in materials: a sampled GI texture in every lit material breaks the 16-sampler budget |
| Samplers | Automatic stacking inside the layered material | Caller passes arrays and indices: every scene must be rewritten to benefit |

## Design

### 1. God rays (`src/volumetrics.js`)
- Blur in two passes, `depthAwareBlur(x, depth, vec2(1, 0), camera)` then `vec2(0, 1)`, each through a
  texture node at the god-ray resolution scale.
- Pass `depthAwareBlend` a texture for the scene colour (`convertToTexture`) and the blurred texture
  for the rays. `strength` scales the blurred ray weight inside the last blur texture and `tint` is
  the `blendColor`, so both stay live uniforms. (As built: `depthAwareBlend` mixes the scene towards
  `blendColor` by the ray weight, so scaling the colour by strength would darken the scene.)
- `createGodraysEffect` keeps its return shape `{ node, godraysNode, strength, tint }`.
- `createPost` is unchanged apart from what the wrapper needs; `canShadowRaymarch` stays as is.

### 2. Ray tracing (`src/post.js`, `src/raytracing.js`)
- `createPost` collects AO terms and sun-shadow terms into two lists as it builds stages (GTAO, contact
  shadows, ray-traced AO, ray-traced shadow) and installs **one** context node whose `getAO` multiplies
  all AO terms and whose `getShadow` multiplies all shadow terms for the sun. No nesting of contexts
  that share a key.
- `createRayTracedLighting` keeps `aoNode()` and `shadowNode()`. `createContextNode` stays exported for
  standalone use but no longer takes `baseContext`; a caller that needs both composes through
  `createPost`. `types/index.d.ts` follows.
- `demo/main.js` `setRayTracing(true)` when no tracer existed at creation currently swaps
  `scenePass.contextNode` by hand. It goes through a small `post.setRayTracing(tracer)` that rebuilds
  the combined context, so the late-enable path cannot reintroduce the collision.
- Transparent materials keep three's behaviour (no AO).

### 3. VXGI (`src/post.js`, `src/quality.js`)
- Composite `albedo × vxGI ÷ π`.
- Presets: `intensity` 1.2 → about 1.0 and 1.35 → about 1.0–1.1, tuned by eye in the gallery and the
  neon alley, with before/after frames shown to Jacek before the numbers are fixed.
- GTAO stays on under VXGI (`useAO` no longer tests `useVXGI`); the VXGI AO term is dropped from the
  composite so occlusion is not applied twice. If the pair measures worse than VXGI's own AO, keep
  VXGI's and say so.
- When GTAO is not running (`g.ao=off`, or no prepass scene), VXGI's own AO term stays in the
  composite so the frame is never left with no occlusion at all.

### 4. Texture arrays (`src/shaders/surface.js`)
- New `stackTextures(textures, name)` for canvas, image and data textures: same size, format, type and
  colour space required, returns a mipmapped `DataArrayTexture` or `null`. `stackCompressedTextures`
  is unchanged.
- `createLayeredSurfaceMaterial`, when `layerB` is present, tries to stack each of the three pairs
  (albedo, normal, ORMH), choosing the compressed or plain helper by texture kind. A stacked pair is
  read as `texture(array, uv).depth(layer)`; a pair that cannot stack keeps today's two reads. Stacked
  arrays are cached per texture pair so materials sharing layers share the array.
- Originals are not disposed: `userData.trace` (path tracer stand-in) still points at them. Arrays
  are reference-counted per texture pair and disposed with the last material that uses them.
  `material.userData.stacked = { albedo, normal, ormh }` records the array used for each map.
- Result: 6 samplers → 3 for a matching two-layer material; Ultra on `sanctuary-stone` goes 17 → 14.
- `inspectMaterials` counts an array as one sampler.
- New export: module, `src/shaders/index.js`, `src/index.js`, `types/index.d.ts`.

## Proof

Render tests in `tests/render/scenes.test.mjs`, measured with `readLuma` from `harness.mjs`:

- Ray tracing: gallery, High, `g.raytracing=rt-shadows-rtao` differs from off by more than 4× the
  measured noise floor.
- VXGI: gallery, High, `g.vxgi=64-voxels` mean luma within ±15% of off.
- God rays: a case with a non-CSM shadow-casting light and `godrays.mode: 'shadow'` renders with no
  console error and a non-black frame.
- Ultra: `fog-monolith` at `quality=ultra` loads with no validation error.

Unit tests: `stackTextures` accepts and rejects the right inputs; the layered material reports 3
texture reads when stacked and 6 when not; `createPost` with a stub tracer installs a single context
whose `getAO` includes both terms.

## Left to the builder

- Blur sharpness and radius for the god-ray passes, and whether the blurred rays need an `rtt` wrapper
  or `convertToTexture`.
- Exact VXGI preset numbers (within the before/after review above).
- How `stackTextures` reads pixels from canvas and image sources, and whether r187 generates mipmaps
  for a `DataArrayTexture` on WebGPU or the helper must build the chain itself. Verify, do not assume.
- Whether `.grad()` and the parallax `.level()` reads work unchanged on an array texture in r187 TSL;
  if one does not, that read falls back to the unstacked texture.
- The scene used for the raymarched god-ray render case (an existing one with a spot or a dedicated
  light, or a small addition to `demo/dropin.html`).
- Update `CLAUDE.md` (sampler budget paragraph, god-ray note) and the reel spec's "not shown" table
  once the fixes land.
