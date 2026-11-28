# `directed-lighting`

Complete standalone WebGPU lighting, global illumination, hybrid BVH ray tracing, GPU lightmapping, photometric IES/Projector lights, volumetrics, look presets, diagnostics, post-processing, and TSL shader pack (`three@0.187.x`, `three/webgpu` + `three/tsl`).

## Quick Start (10 Lines)

```js
import { createRenderer, createDirectedLighting } from 'directed-lighting';

const { renderer } = await createRenderer();
const rig = createDirectedLighting(renderer, scene, camera, {
  preset: 'high',
  look: 'cathedral-chiaroscuro',
  enableAutoScaler: true,
});
rig.prepareGLTF(gltf); // auto-wires shadows, IBL, glass/water/foliage & path-tracer stand-ins

renderer.setAnimationLoop(() => {
  rig.update(clock.getDelta());
  rig.render();
});
```

## What's Inside

- **Turnkey Facade & glTF Auto-Wirer (`directed-lighting/rig`)**:
  - `createDirectedLighting(renderer, scene, camera, opts)` — single-call orchestrator for sky, daylight, weather, post, volumetrics, auto-exposure, auto-scaler, hybrid BVH ray tracing, GPU lightmapping, path-tracing wipe, and `.dispose()`.
  - `prepareGLTF(gltfOrRoot, rig, rules)` — sets shadow flags, wires `userData.trace` and (without a rig) IBL (never `lightsNode`, so your own lights stay visible), lists opaque meshes in `staticMeshes` (pass static roots to `rig.addLevel` to merge, and moving objects to `rig.addActor`), extracts emissive sources, and upgrades glass/water/foliage materials.
- **Artist Look Workflow (`directed-lighting/presets`, `schemas/look.schema.json`)**:
  - `LOOK_THEMES` — 7 curated themes (`desert-cinema`, `cyberpunk-wet`, `nordic-fog`, `cathedral-chiaroscuro`, `studio-neutral`, `bleach-bypass`, `golden-hour`).
  - `serializeLook`, `applyLookPreset`, `validateLookPreset`, `encodeLookToParam`, `decodeLookFromParam` — one-click JSON export/import and `?look=...` share links with zero shader reloads.
- **Ray Tracing Baked Into the Kit (`directed-lighting/raytracing`, `directed-lighting/lightmapper`, `directed-lighting/pathtraced`)**:
  - `createRayTracedLighting` — **Real-Time Hybrid GPU BVH Ray Tracing** (`three-mesh-bvh/webgpu`): builds TLAS/BLAS storage buffers and evaluates fragment-callable WGSL **ray-traced soft sun shadows** and **ray-traced ambient occlusion (RTAO)** via `builtinShadowContext` / `builtinAOContext`.
  - `createGPULightMapper`, `ensureLightmapUVs` — **In-Engine WebGPU GPU Lightmap Baker** wrapping Three.js r187 `LightMapper` + `VXGIVolume` (`vxgiIrradiance`) with automatic `uv1` atlas packing.
  - `createPathTraced`, `renderSkyEquirect` — **WebGPU Path-Traced Reference** (`three-gpu-pathtracer/webgpu`, tree-shaken & lazily loaded) with **Split-Screen Raster ↔ Path-Trace Wipe**, live **Spatial Denoiser** (`DenoiseNode`), Sobol/blue-dither sampling, and physical transmissive glass stand-ins.
- **Next-Tier Three.js r187 Lights & Auto-Scaling (`directed-lighting/photometric`, `directed-lighting/autoscaler`)**:
  - `createIESSpotLight`, `loadIESProfile`, `parseIESProfile`, `makeProceduralIESTexture` — photometric `THREE.IESSpotLight` fixtures.
  - `createProjectorLight`, `makeProjectionTexture` — `THREE.ProjectorLight` for stained-glass windows, caustics, and architectural gobos.
  - `enableClusteredLighting` — Forward+ `ClusteredLighting` for 50–1000+ simultaneous point/spot lights.
  - `createAutoScaler` — rolling frame-time dynamic resolution scaler for FSR 1 / `scenePass`.
- **Guardrails, Visual Debug Views & CLI (`directed-lighting/diagnostics`, `bin/directed-lighting.mjs`)**:
  - `inspectMaterials` — WebGPU **16-Sampler Budget Doctor** flagging materials near or over the per-stage limit.
  - `createDebugViewController` — live zero-reload debug modes: `lit`, `albedo`, `normals`, `metalrough`, `ao`, and `sampler-heatmap`.
  - `npx directed-lighting validate <look.json>` | `themes` | `check --url <url>` — preset validation and headless Playwright visual/budget check CLI.
- **Core Sky, Volumetrics, Post-Processing & TSL Shaders**:
  - `createSky`, `createDust`, `createDaylight`, `createWeather`, `createVolumetricFogVolume`, `createVolumetricPass`, `createGodraysEffect`, `createScreenSpaceGodrays`.
  - `createPost`, `displayOf`, `createColorGradeUniforms`, `applyLiveColorGrade`, `parseCubeLUT`, `createAutoExposure`, `createReflection`, `createControls` (`F2`).
  - `directed-lighting/shaders`: `SkyReflection`, `applyBakedLight`, `createLayeredSurfaceMaterial`, `createEmissiveMaterial`, `createFoliageMaterial`, `createSpills`, `createWaterMaterial`, `createGlassMaterial`, `createSubsurfaceMaterial`.

## License & Contributing

Released under the [MIT License](LICENSE): free to use, change, and ship in commercial or non-commercial projects, as long as the copyright and license notice stay with the code. Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Running the Demo, Tests & CLI

```sh
npm install
npm test                                    # unit tests (vitest, no GPU)
npm run dev                                 # 5-scene interactive WebGPU demo on http://127.0.0.1:8785/
npm run build:demo                          # production demo bundle
npx directed-lighting themes                # list built-in Look Themes
npx directed-lighting validate my-look.json # validate a Look Preset JSON file
```
