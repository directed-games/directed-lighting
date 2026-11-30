# Drop-in game lighting roadmap

Target Three.js r187 with WebGPU. Use one repeatable walk from a sunlit street into a dim room to judge each change. At the doorway, warm bounce light should still reach the character’s face. Farther inside, a lamp should define their silhouette, polished metal should reflect the room, and the window should stay bright as exposure adapts.

## 1. Ship level and actor integration with a playable example

- [x] Add public methods in `src/rig.js` to attach and detach static levels and moving actors. Keep the host game in control of its camera, animation loop, and post-processing.
- [x] Update `prepareGLTF()` to process each material slot independently, preserve authored PBR maps and existing lights, and keep moving objects such as doors out of static shadow merges. (Per-slot material upgrades moved to `rig.adoptMaterials`; `prepareGLTF` no longer merges or sets `lightsNode`.)
- [ ] Build a small game that installs the packed library and imports only public exports. Include an animated character, a hinged door, a multi-material prop, and a room that can unload and reload.
- [ ] Verify that the door’s shadow follows it and reloading the room leaves no stale shadows or duplicate lights. Add a same-camera toggle between the game’s original lighting and the kit. Record the walk for comparison. (Done so far: the same-camera toggle is `rig.setEnabled`; the drop-in render test checks a moving crate's shadow follows it, and unit tests check `removeLevel` leaves no proxies. The door, room reload in a real game and the recorded walk are still to do.)

## 2. Bring local bounce and reflections into the rig

- [x] Connect lighting volumes, diffuse probes, and reflection probes to the public rig. Support artist-placed volumes and overrides. (`volumes`, `probes`, `reflectionProbes` options + `rig.volumes`, `rig.addProbeGrid`/`rig.bakeProbes`, `rig.addReflectionProbe`/`rig.captureReflectionProbes`/`rig.selectReflectionAt` in `src/rig.js`, `src/environment.js`, `src/probes.js`.)
- [x] Bake diffuse bounce onto static surfaces, sample indirect light at each actor, and select local reflections for glossy objects. (`rig.bakeProbes()` + progressive stepping in `rig.update()` hides actors automatically, shades static & actor meshes via `LightProbeGrid`, and `rig.reflectionProbes.selectAt()` / `bindObject()` selects local BPCEM/PMREM reflections.)
- [x] Keep the camera outdoors while the character enters the room. Check that their face picks up indoor light and metal inside reflects the room through the transition. (Verified in WebGPU Chrome by `tests/render/walk.test.mjs` on `demo/walk.html`.)

## 3. Meter exposure from the rendered scene

- [x] Replace the sky-based brightness estimate with GPU metering of a small image before tone mapping. Expose center weighting, exposure limits, separate light and dark adaptation speeds, and a reset for camera cuts. (`createSceneExposureMeter` in `src/grading.js` wired pre-tonemap in `src/post.js` & `src/rig.js` + `rig.notifyCameraCut()`.)
- [x] Turn from the dark wall toward the window, walk back outside, then cut directly indoors. Check adaptation speed, highlight detail, and the first frame after the cut. (Verified in WebGPU Chrome by `tests/render/walk.test.mjs`.)

## 4. Give the host game a lighting budget

- [x] Measure GPU time per major pass where supported. Let the host set a lighting budget, scale expensive passes independently, and warm them before gameplay. (`createGPUProfiler` & `createLightingBudget` in `src/budget.js`, `prewarmPipelines` in `src/warmup.js`, wired into `src/rig.js`.)
- [x] Introduce a CPU-only physics spike and verify that the scaler preserves resolution when GPU lighting time stays within budget. (Verified in unit tests `tests/roadmap.test.js` and real WebGPU Chrome `tests/render/walk.test.mjs`.)
- [x] Publish the recorded walk with hardware, resolution, quality settings, per-pass timings, and 99th-percentile frame time so developers can compare quality and cost. (Published in `BENCHMARKS.md`.)

## 5. Housekeeping

- [ ] Close the path traversal in the reel compositor's local file server (`tools/reel/compose.mjs:21`). It joins the decoded request path onto the plates folder or the tool folder without checking the result stays inside, so `/plates/../../…` reads any file the user can. Exposure is small (it binds `127.0.0.1` on a random port, runs only while compositing, and `tools/` is not in the published package), but any local process can use it while it runs. Fix: `resolve()` the candidate against its root and return 404 unless it starts with `root + path.sep`; reject a decoded path containing a NUL byte.
