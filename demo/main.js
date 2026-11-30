// Multi-scene WebGPU showcase entrypoint for directed-lighting.
// Swap scenes via the top-left switcher bar, keyboard keys 1–5, or ?scene=<id>.
// Interactive features:
// - Draggable on-canvas Raster <-> Path-Traced split-screen wipe
// - Shift + Drag live sun azimuth & elevation scrubbing
// - Live Rainstorm mode (wetness ramp, GPU rain streaks, puddle ripples, lightning)
// - Cinematic Auto-Tour (P), Handheld Torch (L), Photo Mode (H), PNG Snap
// - Drag-and-drop local `.glb`/`.gltf` models and `.hdr`/`.exr` skyboxes
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  createLightingContext,
  createRenderer,
  QUALITY_PRESETS,
  upscaleSettings,
  createStill,
  createWarmup,
  createSky,
  createDust,
  createDaylight,
  createWeather,
  createPost,
  createReflection,
  createAutoExposure,
  createAutoScaler,
  createDebugViewController,
  createGPULightMapper,
  createRayTracedLighting,
  createStormSystem,
  createTourController,
  createSunScrubber,
  createFlashlight,
  captureScreenshot,
  loadEnvironment,
  inspectMaterials,
  serializeLook,
  applyLookPreset,
  decodeLookFromParam,
  mergeStillDepth,
  mergeStillShadows,
  createContactShadows,
  createAudit,
  createControls,
  createFroxelVolumetricFog,
  setWind,
  createProbeManager,
  createReflectionProbeManager,
} from '../src/index.js';
import { SCENES, resolveScene } from './scenes/index.js';
import { createAssetLoader } from './assets.js';
import { resolveSceneOptions } from './host/sceneOptions.js';
import { createBounceScheduler } from './host/bounce.js';
import { applyVolumeSample } from './host/volumes.js';
import assetManifest from './assets.manifest.json';

const query = new URLSearchParams(location.search);
const status = document.getElementById('status');
const say = (text) => { if (status) status.textContent = text; };

const loaderEl = document.getElementById('dl-loader');
const loaderFill = document.getElementById('dl-loader-fill');
const loaderStep = document.getElementById('dl-loader-step');
const setLoader = (pct, msg) => {
  if (loaderFill) loaderFill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  if (loaderStep && msg) loaderStep.textContent = msg;
};
const hideLoader = () => {
  if (loaderEl && !loaderEl.classList.contains('done')) {
    setLoader(100, 'Ready');
    loaderEl.classList.add('done');
  }
};

const formatHour = (v) => `${String(Math.floor(v) % 24).padStart(2, '0')}:${String(Math.floor((v % 1) * 60)).padStart(2, '0')}`;

/** Builds the top-left scene switcher bar and binds number keys 1–5. */
function mountSceneSwitcher(activeScene) {
  const tabs = document.getElementById('scene-tabs');
  const caption = document.getElementById('scene-caption');
  if (!tabs) return;
  const switchTo = (sceneId) => {
    if (sceneId === activeScene.id) return;
    const next = new URLSearchParams(location.search);
    next.set('scene', sceneId);
    next.delete('time');
    next.delete('weather');
    next.delete('look');
    location.search = next.toString();
  };

  SCENES.forEach((sc, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = sc.id === activeScene.id ? 'active' : '';
    btn.innerHTML = `<span class="num">${idx + 1}</span>${sc.name}`;
    btn.title = `${sc.tagline} (Press ${idx + 1})`;
    btn.addEventListener('click', () => switchTo(sc.id));
    tabs.append(btn);
  });

  if (caption) caption.textContent = `${activeScene.name} — ${activeScene.tagline} · Keys 1–${SCENES.length}`;

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    const n = Number(e.key);
    if (n >= 1 && n <= SCENES.length) switchTo(SCENES[n - 1].id);
  });
}

async function start() {
  const activeScene = resolveScene(query.get('scene'));
  mountSceneSwitcher(activeScene);

  const ctx = createLightingContext();
  const presetName = QUALITY_PRESETS[query.get('quality')] ? query.get('quality') : 'high';
  const opts = resolveSceneOptions(activeScene, QUALITY_PRESETS[presetName], query);
  const { quality, changed } = opts;
  const still = createStill(query);
  const upscale = upscaleSettings(quality, query);
  const resolutionScale = query.has('res') ? Math.max(0.5, Math.min(2, +query.get('res') || 1)) : 1;

  setLoader(20, 'Initializing WebGPU…');
  const { renderer, backend, limits } = await createRenderer({ allowWebGL: false });
  setLoader(48, `Building ${activeScene.name}…`);
  const container = document.getElementById('viewport');
  container.appendChild(renderer.domElement);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.pixelRatio) * resolutionScale);
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 9000);
  const firstCam = Object.values(activeScene.cameras)[0];
  camera.position.set(...firstCam.pos);
  scene.add(camera);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...firstCam.target);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.495;

  const sky = createSky(scene, renderer, undefined, quality, {
    context: ctx,
    model: query.get('sky') === 'physical' ? 'physical' : 'stylized',
    ...opts.sky,
  });
  if (activeScene.defaultFogScale != null && sky.uniforms.fogScale) {
    sky.uniforms.fogScale.value = activeScene.defaultFogScale;
  }
  const env = sky.environment();
  const volumetricScene = new THREE.Scene();

  // Interactive Storm (rain streaks + lightning + wetness) and Handheld Torch wired into all scene lights
  const storm = createStormSystem(scene, { sky, enabled: false, context: ctx });
  const flashlight = createFlashlight(scene, { intensity: 95, distance: 38, angle: Math.PI / 5.2, penumbra: 0.55, castShadow: false, enabled: false });
  const extraLights = [storm.lightningLight, flashlight.light];

  // Build the active showcase scene
  const assets = createAssetLoader({ manifest: assetManifest, gltfLoader: new GLTFLoader(), textureLoader: new THREE.TextureLoader() });
  const built = activeScene.build({ scene, volumetricScene, sky, env, quality, ctx, extraLights, assets });
  // A scene that loads assets returns `ready`; the merges below read its meshes only once it settles.
  // A rejection (AssetMissingError) reaches start().catch, which writes the message to #status.
  if (built.ready) {
    setLoader(60, 'Loading assets…');
    await built.ready;
  }
  setLoader(72, 'Compiling lighting & post pipeline…');

  if (built.stillMeshes && built.stillMeshes.length) {
    mergeStillShadows(scene, built.stillMeshes, sky.sun);
  }
  let occlusionScene = null;
  if ((quality.ao || quality.reflect) && built.depthMeshes && built.depthMeshes.length) {
    occlusionScene = new THREE.Scene();
    mergeStillDepth(occlusionScene, built.depthMeshes);
  }
  createDust(scene, quality, sky, { context: ctx });

  const mirror = quality.reflect ? createReflection({
    renderer,
    camera,
    quality: quality.reflect,
    renderScale: upscale.scale,
    plane: built.mirrorPlane ?? 0,
    walls: occlusionScene ? occlusionScene.children : [],
    glowing: built.glowingMeshes || [],
    moving: built.mirrorMoving || [sky.dome],
    lamps: built.mirrorLamps || [],
    spots: built.mirrorSpots || null,
    context: ctx,
  }) : null;

  let raytracer = null;
  if (quality.raytracing) {
    say('Building GPU BVH for hybrid ray tracing…');
    const rtCfg = typeof quality.raytracing === 'object' ? quality.raytracing : {};
    raytracer = await createRayTracedLighting(scene, rtCfg);
  }

  const hasVolumetrics = volumetricScene.children.length > 0;
  const froxelFog = query.get('froxel') === '1' ? createFroxelVolumetricFog(renderer) : null;
  const post = createPost(renderer, scene, camera, quality, {
    ...(query.get('tone') ? { tone: query.get('tone') } : {}),
    occlusion: quality.ao ? occlusionScene : null,
    volumetricScene: hasVolumetrics ? volumetricScene : null,
    froxelFog,
    raytracing: raytracer,
    sun: sky.sun,
    sky,
    upscale,
    mirror,
    context: ctx,
    ...(opts.exposureMeter ? { exposureMeter: opts.exposureMeter } : {}),
  });
  // The frame-metered exposure, for a scene that asked for it and a GPU that can run it.
  const meter = opts.exposureMeter && post.exposureMeter && post.exposureMeter.supported ? post.exposureMeter : null;
  if (query.get('overlay')) post.setOverlay(query.get('overlay'));
  // `?vxgi=<n>` sets the live Voxel GI bounce strength (the F2 slider shows the same value).
  if (post.vxgiIntensity && query.has('vxgi') && Number.isFinite(+query.get('vxgi'))) {
    post.vxgiIntensity.value = Math.min(4, Math.max(0, +query.get('vxgi')));
  }

  const contact = createContactShadows(scene);
  contact.mesh.userData.trace = false;
  contact.mesh.material.userData.trace = false;
  const contactGroup = contact.group('actors');

  const autoExposure = createAutoExposure({ minGain: 0.75, maxGain: 1.55, targetLuma: 0.45 });
  // The F2 auto-exposure checkbox drives the meter for a scene that asked for it (on by default there).
  const autoExposureControl = meter
    ? { get enabled() { return meter.enabled; }, setEnabled: (on) => meter.setEnabled(on) }
    : autoExposure;
  const autoScaler = createAutoScaler({ post, renderer, targetFps: 60, minScale: 0.5, maxScale: 1.0, enabled: false, context: ctx });
  const debugViews = createDebugViewController(scene);
  if (query.get('debug')) debugViews.setMode(query.get('debug'));
  let activeZoneName = null;

  const initialHour = query.has('time') ? +query.get('time') : activeScene.defaultHour;
  const daylight = createDaylight({
    sky,
    renderer,
    query,
    still,
    hour: initialHour,
    minutes: query.has('day') ? +query.get('day') : 0,
    context: ctx,
    ...opts.daylight,
  });
  const weather = createWeather({ sky, query, hold: activeScene.defaultWeather || 'haze' });

  // Bounce that follows the hour, for a scene that returns a `probeGrid` (`?bounce=0` skips it; the grid
  // stays in the scene unbaked, so the shaders are the same either way). The grid is baked at the current
  // hour and re-baked when the hour moves; each finished bake re-captures the reflection probes and
  // rebinds them to their objects.
  const bounce = built.probeGrid && query.get('bounce') !== '0' ? createSceneBounce() : null;
  function createSceneBounce() {
    const grid = built.probeGrid;
    const hidden = () => (built.bakeHidden ? built.bakeHidden() : []);
    const probes = createProbeManager({ grids: [grid], renderer, scene, sky, getHidden: hidden, context: ctx });
    const reflections = built.reflectionProbes || [];
    const reflectionManager = createReflectionProbeManager({ probes: reflections.map((r) => r.probe) });
    // three.js r187 keys render objects by the target's attachment layout. A reflection probe's cube
    // target (one RGBA half-float texture with depth) matches the grid bake's face target, but the bake
    // renders through an ArrayCamera and the capture through six cameras, and the camera count is part
    // of each render object's cache key: every switch between them rebuilt every material (about 100 ms,
    // twice per re-bake). A stencil buffer, set before the first capture, gives the capture its own.
    for (const { probe } of reflections) probe.renderTarget.stencilBuffer = true;
    // The grid is in the room's own light set, so a bake would also capture its previous contents: the
    // last hour's bounce would leak into the new one. It contributes nothing while it bakes.
    const bake = {
      reset: () => probes.reset(),
      step(n) {
        const level = grid.intensity;
        grid.intensity = 0;
        try { return probes.step(n); } finally { grid.intensity = level; }
      },
      get done() { return probes.done; },
    };
    const capture = () => {
      reflectionManager.captureAll(renderer, scene, { hidden: hidden() });
      for (const { objects } of reflections) for (const o of objects) reflectionManager.bindObject(o, { fallbackEnv: env });
    };
    return createBounceScheduler({ bake, capture });
  }
  // The sky's environment map was captured in createSky, before createDaylight set the hour's sky
  // colours, and the kit refreshes it only when the hour changes: until then every material lit by it
  // saw the stock sky. A scene with a probe grid (The Room) re-captures it now, before the first bake.
  if (built.probeGrid) sky.environment(true);
  // The URL look comes before the first bake, which should hold the hour and look the first frame shows.
  const urlLook = decodeLookFromParam(query.get('look'));
  if (urlLook) {
    applyLookPreset(urlLook, { daylight, weather, sky, post, context: ctx });
  }
  if (bounce) {
    setLoader(80, 'Baking bounce…');
    // The bake is synchronous: yield one frame so the loader's text paints first.
    await new Promise(requestAnimationFrame);
    sky.follow(controls.target);
    // The scene sets its practicals for the hour in update(); with a long step every fade snaps, so the
    // first bake holds the desk lamp and oil lamp the first frame shows, not their constructor levels.
    if (built.update) built.update(0, 1e3, camera, contactGroup);
    bounce.force(daylight.hour);
  }
  const warmup = createWarmup(scene, { frames: 3 });

  // --- On-Canvas Draggable Split-Screen Wipe ---
  const ptWipeEl = document.getElementById('pt-wipe');
  const ptWipeLine = document.getElementById('pt-wipe-line');
  const ptWipeHandle = document.getElementById('pt-wipe-handle');
  const ptTagLeft = document.getElementById('pt-tag-left');
  const ptTagRight = document.getElementById('pt-tag-right');
  let ui = null;

  function syncWipeOverlay(x) {
    if (!ptWipeEl || !ptWipeLine || !ptWipeHandle) return;
    const pct = `${(x * 100).toFixed(2)}%`;
    ptWipeLine.style.left = pct;
    ptWipeHandle.style.left = pct;
    if (ptTagLeft) ptTagLeft.style.opacity = x > 0.1 ? '1' : '0';
    if (ptTagRight) ptTagRight.style.opacity = x < 0.9 ? '1' : '0';
  }

  if (ptWipeHandle) {
    let wiping = false;
    const moveWipe = (clientX) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      if (traced && traced.setWipe) traced.setWipe(x);
      syncWipeOverlay(x);
      if (ui && ui.setWipeValue) ui.setWipeValue(x);
    };
    ptWipeHandle.addEventListener('pointerdown', (e) => {
      wiping = true;
      ptWipeHandle.setPointerCapture && ptWipeHandle.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });
    window.addEventListener('pointermove', (e) => { if (wiping) moveWipe(e.clientX); });
    window.addEventListener('pointerup', () => { wiping = false; });
    window.addEventListener('pointercancel', () => { wiping = false; });
  }

  // Live WebGPU path-tracing, hybrid BVH ray-tracing, and GPU VXGI lightmapper controls
  let traced = null, lightmapper = null, ptSyncTimer = 0;
  const schedulePtLightingSync = () => {
    if (!traced) return;
    clearTimeout(ptSyncTimer);
    ptSyncTimer = setTimeout(() => { if (traced) traced.syncLighting(); }, 180);
  };
  const origSetHour = daylight.setHour.bind(daylight);
  daylight.setHour = (h, opts) => { origSetHour(h, opts); schedulePtLightingSync(); };
  const origWeatherSet = weather.set.bind(weather);
  weather.set = (w, opts) => { origWeatherSet(w, opts); schedulePtLightingSync(); };

  async function setPathTracing(on) {
    if (!on) {
      if (traced) { traced.dispose(); traced = null; }
      if (ptWipeEl) ptWipeEl.hidden = true;
      say('');
      return;
    }
    if (traced) return;
    tour.stop();
    const { createPathTraced } = await import('../src/pathtraced.js');
    // Start in 50/50 interactive split-screen compare so the Real-Time vs Path-Traced contrast wows immediately!
    traced = await createPathTraced({ renderer, scene, camera, sky, post, say, wipe: 0.5, context: ctx });
    if (ptWipeEl) {
      ptWipeEl.hidden = false;
      syncWipeOverlay(0.5);
    }
    if (ui && ui.setWipeValue) ui.setWipeValue(0.5);
    say('Path traced · drag ⇄ handle to compare');
  }

  async function setRayTracing(on) {
    if (!on) {
      if (raytracer) {
        raytracer.setShadowEnabled(false);
        raytracer.setAOEnabled(false);
      }
      say('');
      return;
    }
    if (!raytracer) {
      say('Building GPU BVH for hybrid ray tracing…');
      raytracer = await createRayTracedLighting(scene, { shadowSamples: 2, aoSamples: 4 });
      post.setRayTracing(raytracer);
      say('');
    } else {
      raytracer.setShadowEnabled(true);
      raytracer.setAOEnabled(true);
    }
  }

  async function bakeLightmap(samples = 24) {
    if (lightmapper) lightmapper.dispose();
    const bakeTargets = built.stillMeshes && built.stillMeshes.length ? built.stillMeshes : null;
    lightmapper = createGPULightMapper({
      renderer,
      scene,
      meshes: bakeTargets,
      size: 512,
      vxgiResolution: 64,
      vxgiBounces: 1,
      coneCount: 8,
    });
    lightmapper.bake(samples, { applyImmediately: true, intensity: 0.85 });
    return lightmapper;
  }

  // --- Custom `.hdr` / `.exr` IBL Skybox drop loader ---
  let customHdr = null;
  const hdrResetBtn = document.getElementById('hdr-reset-btn');
  async function loadHDRFile(file) {
    const ext = /\.exr$/i.test(file.name) ? 'exr' : 'hdr';
    const blobUrl = URL.createObjectURL(file);
    say(`Loading ${file.name}…`);
    try {
      const loaded = await loadEnvironment(renderer, blobUrl, { format: ext });
      if (customHdr) customHdr.dispose();
      customHdr = loaded;
      scene.environment = loaded.texture;
      scene.background = loaded.texture;
      sky.dome.visible = false;
      if (sky.starfield) sky.starfield.sprite.visible = false;
      scene.traverse((o) => {
        if (o.material && o.material.envMap) o.material.envMap = loaded.texture;
      });
      if (hdrResetBtn) hdrResetBtn.hidden = false;
      if (glbBar) glbBar.hidden = false;
      say(`HDRI active: ${file.name}`);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  function resetCustomHDR() {
    if (!customHdr) return;
    customHdr.dispose();
    customHdr = null;
    sky.dome.visible = true;
    if (sky.starfield) sky.starfield.sprite.visible = true;
    const procEnv = sky.environment(true);
    scene.environment = procEnv;
    scene.background = null;
    scene.traverse((o) => {
      if (o.material && o.material.envMap) o.material.envMap = procEnv;
    });
    if (hdrResetBtn) hdrResetBtn.hidden = true;
    if (!handleLoadGLB && glbBar) glbBar.hidden = true;
    say('Restored procedural sky');
  }
  if (hdrResetBtn) hdrResetBtn.addEventListener('click', resetCustomHDR);

  // --- Cinematic Auto-Tour, Shift+Drag Sun Scrub, Storm, Torch & Photo Mode ---
  const btnTour = document.getElementById('btn-tour');
  const btnStorm = document.getElementById('btn-storm');
  const btnLightning = document.getElementById('btn-lightning');
  const btnTorch = document.getElementById('btn-torch');
  const btnPhoto = document.getElementById('btn-photo');
  const sunPill = document.getElementById('sun-pill');

  const tour = createTourController({
    camera,
    controls,
    cameras: activeScene.cameras,
    daylight,
    segmentSeconds: 5.5,
    sweepDaylight: opts.tourSweep,
    hoursPerSecond: 0.45,
    onStateChange: (on) => {
      if (btnTour) {
        btnTour.classList.toggle('active', on);
        btnTour.textContent = on ? '⏸ Tour' : '▶ Tour';
      }
    },
  });

  // Auto-stop tour the moment the user interacts with OrbitControls
  renderer.domElement.addEventListener('pointerdown', (e) => { if (!e.shiftKey && tour.active) tour.stop(); });
  renderer.domElement.addEventListener('wheel', () => { if (tour.active) tour.stop(); }, { passive: true });

  let sunPillTimer = 0;
  const sunScrubber = createSunScrubber({
    domElement: renderer.domElement,
    daylight,
    controls,
    onScrub: (h, done) => {
      if (tour.active) tour.stop();
      if (ui) ui.syncHour();
      if (sunPill) {
        sunPill.textContent = `☀ Sun · ${formatHour(h)} · Tilt ${Math.round(THREE.MathUtils.radToDeg(daylight.tilt))}°`;
        sunPill.classList.add('active');
        clearTimeout(sunPillTimer);
        if (done) sunPillTimer = setTimeout(() => sunPill.classList.remove('active'), 800);
      }
    },
  });

  const toggleStorm = () => {
    const next = !storm.enabled;
    storm.setEnabled(next);
    if (btnStorm) btnStorm.classList.toggle('active', next);
    if (btnLightning) btnLightning.hidden = !next;
    if (next) storm.triggerLightning();
  };
  const toggleTorch = () => {
    const next = flashlight.toggle();
    if (btnTorch) btnTorch.classList.toggle('active', next);
  };
  let pendingSnapshot = false;

  if (btnTour) btnTour.addEventListener('click', () => tour.toggle());
  if (btnStorm) btnStorm.addEventListener('click', toggleStorm);
  if (btnLightning) btnLightning.addEventListener('click', () => storm.triggerLightning());
  if (btnTorch) btnTorch.addEventListener('click', toggleTorch);
  if (btnPhoto) btnPhoto.addEventListener('click', () => { pendingSnapshot = true; });

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'h') document.body.classList.toggle('photo-mode');
    else if (k === 'p') tour.toggle();
    else if (k === 'l') toggleTorch();
  });

  controls.addEventListener('change', () => { if (traced) traced.reset(); });

  const resize = () => {
    const w = container.clientWidth, h = container.clientHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (traced) traced.reset();
  };
  window.addEventListener('resize', resize);
  resize();

  let frameCap = 0, lastRendered = 0;

  // Wire local `.glb`/`.gltf` & `.hdr`/`.exr` file picker + drag-and-drop
  const glbBar = document.getElementById('glb-bar');
  const glbLoadBtn = document.getElementById('glb-load-btn');
  const glbClearBtn = document.getElementById('glb-clear-btn');
  const glbFileInput = document.getElementById('glb-file-input');
  const glbDrop = document.getElementById('glb-drop');

  const handleLoadGLB = built.loadGLBFile ? async (file) => {
    if (/\.(hdr|exr)$/i.test(file.name)) { await loadHDRFile(file); return null; }
    say(`Loading ${file.name}…`);
    const info = await built.loadGLBFile(file);
    if (glbClearBtn) glbClearBtn.disabled = false;
    if (raytracer) raytracer.rebuild(scene);
    if (traced) { await setPathTracing(false); await setPathTracing(true); }
    say(`Loaded ${file.name} (${info.meshes} meshes)`);
    return info;
  } : null;

  const handleClearGLB = built.clearGLB ? () => {
    built.clearGLB();
    if (glbClearBtn) glbClearBtn.disabled = true;
    if (raytracer) raytracer.rebuild(scene);
    if (traced) { setPathTracing(false).then(() => setPathTracing(true)); }
    say('');
  } : null;

  if (handleLoadGLB && glbBar) {
    glbBar.hidden = false;
    if (glbLoadBtn && glbFileInput) {
      glbLoadBtn.addEventListener('click', () => glbFileInput.click());
      glbFileInput.addEventListener('change', async () => {
        const f = glbFileInput.files && glbFileInput.files[0];
        if (!f) return;
        try { await handleLoadGLB(f); }
        catch (err) { console.error(err); say(`File error: ${(err && err.message) || err}`); }
        finally { glbFileInput.value = ''; }
      });
    }
    if (glbClearBtn && handleClearGLB) {
      glbClearBtn.addEventListener('click', handleClearGLB);
    }
  }

  // Global viewport drag-and-drop: supports .hdr/.exr on ALL scenes, and .glb/.gltf on Field stage
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; if (glbDrop) glbDrop.classList.add('active'); });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; if (glbDrop) glbDrop.classList.remove('active'); } });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    if (glbDrop) glbDrop.classList.remove('active');
    const files = e.dataTransfer && e.dataTransfer.files ? [...e.dataTransfer.files] : [];
    const hdrFile = files.find((f) => /\.(hdr|exr)$/i.test(f.name));
    const glbFile = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
    try {
      if (hdrFile) await loadHDRFile(hdrFile);
      if (glbFile) {
        if (handleLoadGLB) await handleLoadGLB(glbFile);
        else say('Switch to Scene 5 (Grass Field · GLB) to load .glb models.');
      }
    } catch (err) {
      console.error(err);
      say(`Drop error: ${(err && err.message) || err}`);
    }
  });

  // A scene's quality override is part of every preset it runs, so the panel's "Preset's (…)" labels
  // name what actually runs there.
  const panelPresets = activeScene.quality
    ? Object.fromEntries(Object.entries(QUALITY_PRESETS).map(([k, p]) => [k, { ...p, ...activeScene.quality }]))
    : undefined;
  ui = createControls({
    query,
    name: presetName,
    presets: panelPresets,
    backend,
    upscale,
    scene,
    post,
    daylight,
    sky,
    weather,
    mirror,
    autoExposure: autoExposureControl,
    autoScaler,
    debugViews,
    renderer,
    settingsChanged: changed,
    cameras: activeScene.cameras,
    onSelectCamera: (_id, cfg) => {
      tour.stop();
      camera.position.set(...cfg.pos);
      controls.target.set(...cfg.target);
      controls.update();
      if (cfg.hour != null) { daylight.setHour(cfg.hour); ui.syncHour(); }
      if (traced) traced.reset();
      if (meter && meter.enabled) meter.notifyCut();
    },
    onWindChange: (v) => setWind({ strength: v, context: ctx }),
    onFrameCapChange: (cap) => { frameCap = cap; },
    onAreaLightToggle: built.onAreaLightToggle || null,
    onSpotLightToggle: built.onSpotLightToggle || null,
    onLoadGLB: handleLoadGLB,
    onClearGLB: handleClearGLB,
    onGLBScale: built.setGLBScale || null,
    onGLBHeight: built.setGLBHeightOffset || null,
    onGLBTurntable: built.setGLBTurntable || null,
    onStudioRigToggle: built.setStudioRig || null,
    onWipeChange: syncWipeOverlay,
    frameCap,
    resolutionScale,
    onPathTraceToggle: setPathTracing,
    onRayTraceToggle: setRayTracing,
    onBakeLightmap: () => bakeLightmap(24),
    getPathTracer: () => traced,
    getRayTracer: () => (raytracer && raytracer.uniforms.shadowEnabled.value > 0.5 ? raytracer : null),
    getActiveZone: () => activeZoneName,
    context: ctx,
  });

  if (query.has('pt')) {
    await setPathTracing(true);
    ui.setPathTracingChecked(true);
  } else {
    say('');
  }

  const audit = createAudit({ renderer, scene, camera, quality, name: presetName, settingsChanged: changed, upscale, post, daylight, weather, sky, backend, limits, context: ctx });
  window.__directedLighting = {
    sceneId: activeScene.id,
    sceneApi: built.api || null,
    cameras: activeScene.cameras,
    defaultHour: initialHour,
    ctx, renderer, scene, camera, controls, sky, daylight, weather, post, mirror, autoExposure, autoScaler, debugViews,
    storm, flashlight, tour, sunScrubber, warmup, ui, audit, bounce,
    inspectMaterials: (opts) => inspectMaterials(scene, opts),
    applyLook: (p) => { const r = applyLookPreset(p, { daylight, weather, sky, post, context: ctx }); ui.syncAllLiveUI(); return r; },
    exportLook: (name) => serializeLook({ name, daylight, weather, sky, post, context: ctx }),
    setDebugView: (m) => debugViews.setMode(m),
    setPathTracing,
    setRayTracing,
    bakeLightmap,
    loadHDRFile,
    resetCustomHDR,
    get traced() { return traced; },
    get raytracer() { return raytracer; },
    get lightmapper() { return lightmapper; },
  };

  const timer = new THREE.Timer();
  const camDir = new THREE.Vector3();
  let t = 0, ptFrames = 0, renderedFrames = 0, lastPerf = performance.now();
  setLoader(90, 'Warming up GPU pipelines…');
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    if (frameCap > 0 && now - lastRendered < 1000 / frameCap - 0.5) return;
    const frameMs = now - lastPerf;
    lastPerf = now;
    lastRendered = now;

    timer.update();
    const dt = still || traced ? 0 : Math.min(timer.getDelta(), 0.1);
    t += dt;
    if (!traced) {
      tour.update(dt);
      daylight.update(dt);
      weather.update(daylight.hour);
      storm.update(dt);
      autoScaler.sample(frameMs, now);
    }
    controls.update();
    flashlight.update(camera, dt);
    sky.follow(controls.target);
    if (raytracer) raytracer.update(sky.sunDir);

    const zoneSample = built.volumes ? built.volumes.sample(camera.position) : { exposure: 1, active: [] };
    activeZoneName = zoneSample.active.length ? zoneSample.active[zoneSample.active.length - 1].id : null;
    if (opts.volumeEffects) applyVolumeSample(zoneSample, { sky, ctx, baseFogScale: activeScene.defaultFogScale ?? 1 });
    if (meter && meter.enabled) {
      meter.step(frameMs / 1000);
      if (daylight.setAdaptation) daylight.setAdaptation(zoneSample.exposure);
    } else if (autoExposure.enabled) {
      camera.getWorldDirection(camDir);
      const lookingAtSun = Math.max(0, camDir.dot(sky.sunDir)) * sky.uniforms.sunShown.value;
      const estLuma = (0.18 + sky.uniforms.air.value * 0.35 + lookingAtSun * 0.35) / zoneSample.exposure;
      const aeGain = autoExposure.update(dt, { estimatedLuminance: estLuma });
      if (daylight.setAdaptation) daylight.setAdaptation(aeGain);
      else renderer.toneMappingExposure = renderer.toneMappingExposure * aeGain;
    } else if (daylight.setAdaptation && daylight.adaptation !== 1) {
      daylight.setAdaptation(1);
    }

    if (!traced) {
      if (built.update) built.update(t, still ? 1e3 : dt, camera, contactGroup);
      // After the scene has set its lights for this frame's hour, so a bake never starts on last frame's.
      // Wall-clock seconds, so a re-bake also runs under ?still=1.
      if (bounce) bounce.update(frameMs / 1000, daylight.hour);
      contact.commit();
      renderer.info.reset();
      post.render();
      warmup.step();
    } else {
      if (traced.wipe && traced.wipe.value > 0.001) {
        if (built.update) built.update(t, 0, camera, contactGroup);
        contact.commit();
        if (mirror) mirror.update();
      }
      renderer.info.reset();
      traced.render();
      if (++ptFrames % 10 === 0) {
        const label = `Path-Traced · ${Math.round(traced.samples)} spp`;
        if (ptTagRight) ptTagRight.textContent = label;
        say(`${label} · drag ⇄ handle`);
      }
    }
    if (pendingSnapshot) {
      pendingSnapshot = false;
      captureScreenshot(renderer, `directed-lighting-${activeScene.id}-${Date.now()}.png`);
    }
    if (++renderedFrames === 2) hideLoader();
  });
}

start().catch((error) => {
  console.error(error);
  hideLoader();
  say('Failed to start WebGPU demo: ' + ((error && error.message) || error));
});
