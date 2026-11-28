# Repository Guidelines

## Project structure

This Three.js r187 WebGPU lighting library ships ES modules directly from `src/`. Start at `src/rig.js` for lighting orchestration and `src/shaders/` for TSL material factories.

If you are integrating the kit into a game rather than working on it, read `INTEGRATION.md` instead.

The rig (`createDirectedLighting`) coexists with a host game by default and takes over only through explicit steps. Keep these rules when changing it:

- Every write to a game-owned object or setting goes through `rig.ledger` (`src/ledger.js`), so `setEnabled(false)` can restore the game's look. Objects the kit adds are in `rig.owned`, and coexist passes skip them.
- The rig never sets `lightsNode` or `envMap` on the game's materials and never writes `camera.far`.
- Only `rig.addLevel` merges static shadows (`src/levels.js`); actors are never merged. `prepareGLTF` no longer registers static meshes or swaps materials under a rig; `rig.adoptMaterials` and `rig.adoptLights` (`src/adopt.js`) do the take-over, and `overhaul` runs them all.
- Options: `sun`, `post`, `overhaul`, `worldScale`, `pools`, `environment`, `autoShadows`, `fillScale`, `debug`.
- `rig.check()` (`src/check.js`) is read-only and every item's `fix` must clear it when applied as written. A new item needs its id in `CheckId` in `types/index.d.ts` and a line in `INTEGRATION.md`. When adding a public API, update `src/index.js` and the hand-maintained declarations in `types/index.d.ts`. Expose new public module paths through `package.json` exports.

The Vite demo lives in `demo/`. Register showcase scenes in `demo/scenes/index.js`. Procedural textures and trees live in `demo/textures.js` and `demo/tree.js`. The CLI (`validate`, `themes`, `check`) lives in `bin/directed-lighting.mjs`, and its look-file format is documented in `schemas/look.schema.json`.

## Development commands

- `npm ci` installs the locked dependencies.
- `npm run dev` serves the interactive demo at `http://127.0.0.1:8785/`.
- `npm run build:demo` bundles the demo into `dist-demo/`. Use `npm run preview` to inspect that build.
- `npm test` runs the GPU-independent Vitest suite. Use `npx vitest` for watch mode.

## Coding style and naming

Follow the source style manually. Use two-space indentation, single quotes, semicolons, and explicit `.js` extensions on relative imports. Use camelCase for functions, `create*` for factories, and uppercase names for defaults such as `QUALITY_PRESETS`. Import Three.js rendering primitives from `three/webgpu` and shader nodes from `three/tsl`. Pass the caller’s lighting context through nested factories so separate rigs keep independent uniforms.

## Testing guidelines

Place unit tests under `tests/` with the suffix `.test.js`. Follow `tests/lighting.test.js` for assertions on node graphs, uniforms, and context isolation. The project sets no numerical coverage threshold.

For shader, rig or render-pipeline changes, run `npm run test:render`. This separate suite needs WebGPU-capable Google Chrome (`playwright-core` comes with `npm ci`). `tests/render/scenes.test.mjs` covers the demo scenes; `tests/render/dropin.test.mjs` covers the kit dropped into a plain game scene (`demo/dropin.html`, public exports only). Both share `tests/render/harness.mjs`. Add a render case when introducing a scene or pipeline branch.

## Commits and pull requests

The repository has no commit history yet. Use a short imperative subject such as `Fix fog density at dusk`. In a pull request, describe the behavior change, link any relevant issue, and list the checks you ran. For visual changes, include before-and-after captures with the same demo query, such as `?scene=gallery&quality=high&still=1`.
