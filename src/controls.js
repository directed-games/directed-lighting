// Full graphics, Look Presets, Ray Tracing, Lightmapping, Coloration, Volumetrics, Camera FX,
// Debug Views, and WebGPU 16-Sampler Doctor panel (F2 or top-right button).
import { QUALITY_PRESETS, SETTINGS, optionId, currentOption } from './quality.js';
import { GRADE_NAMES } from './post.js';
import { parseCubeLUT } from './grading.js';
import { LOOK_THEMES, serializeLook, applyLookPreset, encodeLookToParam } from './presets.js';
import { setWind } from './wind.js';
import { inspectMaterials } from './diagnostics.js';
import { defaultContext } from './context.js';

export const CONTROLS = {
  key: 'F2',
  every: 500,
  days: [
    ['Stopped', 0],
    ['30 sec (demo cycle)', 0.5],
    ['4 min', 4],
    ['12 min', 12],
    ['48 min (real-time)', 48],
  ],
  frameCaps: [0, 30, 60, 90, 120, 144],
  storageKey: 'directed-lighting-panel',
};

const CSS = `
#dl-gear { position: fixed; top: 12px; right: 14px; z-index: 30; font: 600 13px system-ui, sans-serif; color: #f3dcc8; background: #2a1a20e0; border: 1px solid #f3dcc855; border-radius: 7px; padding: 7px 12px; cursor: pointer; backdrop-filter: blur(8px); }
#dl-gear:hover { background: #3a2530; }
#dl-panel { position: fixed; top: 50px; right: 14px; z-index: 30; width: min(352px, calc(100vw - 28px)); max-height: calc(100vh - 68px); overflow-y: auto; box-sizing: border-box; padding: 13px 15px; font: 13px system-ui, sans-serif; color: #f3dcc8; background: #1d1217f2; border: 1px solid #f3dcc844; border-radius: 10px; box-shadow: 0 8px 28px #0009; backdrop-filter: blur(10px); }
#dl-panel[hidden] { display: none; }
#dl-panel h3 { margin: 13px 0 6px; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #d9a88a; }
#dl-panel h3:first-child { margin-top: 0; }
#dl-panel details { margin-top: 8px; border-top: 1px solid #f3dcc81f; padding-top: 6px; }
#dl-panel summary { cursor: pointer; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #d9a88a; user-select: none; margin-bottom: 6px; }
#dl-panel label { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 8px; margin: 5px 0; }
#dl-panel label.slider { grid-template-columns: 1fr 3.8em; }
#dl-panel label.slider span:first-child { grid-column: 1 / -1; }
#dl-panel select, #dl-panel input[type=range] { font: inherit; color: inherit; background: #2e1e25; border: 1px solid #f3dcc844; border-radius: 4px; padding: 2px 5px; }
#dl-panel input[type=range] { width: 100%; padding: 0; accent-color: #e98a5c; background: none; border: none; }
#dl-panel input[type=checkbox] { width: 16px; height: 16px; accent-color: #e98a5c; cursor: pointer; }
#dl-panel input[type=file] { width: 100%; font-size: 11px; color: #c9ab98; }
#dl-panel output { text-align: right; font-variant-numeric: tabular-nums; color: #f6cba4; }
#dl-panel .row { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
#dl-panel button { flex: 1 1 0; min-width: 58px; font: 600 12px system-ui, sans-serif; color: #1d1217; background: #e98a5c; border: 0; border-radius: 5px; padding: 6px 8px; cursor: pointer; }
#dl-panel button.quiet { color: #f3dcc8; background: #3a2530; border: 1px solid #f3dcc828; }
#dl-panel button.quiet.active { background: #5a382c; border-color: #e98a5c; color: #fff2e4; }
#dl-panel button:disabled { opacity: 0.45; cursor: default; }
#dl-panel label:has(:disabled) { opacity: 0.42; }
#dl-panel .readout { font: 12px ui-monospace, Consolas, monospace; line-height: 1.55; white-space: pre; color: #f6e7d8; background: #0006; border-radius: 6px; padding: 7px 9px; }
#dl-panel .note { font-size: 11px; color: #c9ab98; margin: 5px 0 0; line-height: 1.4; }
`;

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

export function createControls({
  query = new URLSearchParams(typeof location !== 'undefined' ? location.search : ''),
  name = 'high',
  backend = 'webgpu',
  upscale = { scale: 1, fsr: false },
  scene = null,
  post,
  daylight,
  sky = null,
  weather = null,
  mirror = null,
  autoExposure = null,
  autoScaler = null,
  debugViews = null,
  renderer,
  settingsChanged = [],
  presets = QUALITY_PRESETS,
  settings = SETTINGS,
  cameras = null,
  onSelectCamera = null,
  onWindChange = null,
  onWindDirectionChange = null,
  onFrameCapChange = null,
  onAreaLightToggle = null,
  onSpotLightToggle = null,
  onLoadGLB = null,
  onClearGLB = null,
  onGLBScale = null,
  onGLBHeight = null,
  onGLBTurntable = null,
  onStudioRigToggle = null,
  onWipeChange = null,
  frameCap = 0,
  resolutionScale = 1,
  onPathTraceToggle = null,
  onRayTraceToggle = null,
  onBakeLightmap = null,
  getPathTracer = () => null,
  getRayTracer = () => null,
  getActiveZone = () => null,
  defaultOpen = true,
  context: ctx = defaultContext,
} = {}) {
  if (!document.getElementById('dl-controls-style')) {
    document.head.append(el('style', { id: 'dl-controls-style', textContent: CSS }));
  }

  const savedOpen = store.get(CONTROLS.storageKey);
  const startOpen = savedOpen !== null ? savedOpen === '1' : defaultOpen;
  const gear = el('button', { id: 'dl-gear', type: 'button', title: `Graphics (${CONTROLS.key})`, textContent: '⚙ Graphics' });
  const panel = el('div', { id: 'dl-panel', hidden: !startOpen });
  document.body.append(gear, panel);

  const toggle = (show = panel.hidden) => {
    panel.hidden = !show;
    store.set(CONTROLS.storageKey, show ? '1' : '0');
  };
  gear.addEventListener('click', () => toggle());
  window.addEventListener('keydown', (e) => {
    if (e.code === CONTROLS.key) { e.preventDefault(); toggle(); }
  });
  panel.addEventListener('keydown', (e) => { if (e.code !== CONTROLS.key) e.stopPropagation(); });

  const select = (label, options, value) => {
    const s = el('select', {}, ...options.map(([text, v]) => el('option', { value: String(v), textContent: text, selected: String(v) === String(value) })));
    return [el('label', {}, el('span', { textContent: label }), s), s];
  };
  const slider = (label, { min, max, step, value, show }) => {
    const input = el('input', { type: 'range', min, max, step, value });
    const out = el('output', { textContent: show(value) });
    input.addEventListener('input', () => { out.textContent = show(+input.value); });
    return [el('label', { className: 'slider' }, el('span', { textContent: label }), input, out), input, out];
  };
  const checkbox = (label, checked = false) => {
    const input = el('input', { type: 'checkbox', checked });
    return [el('label', {}, el('span', { textContent: label }), input), input];
  };

  // --- Camera Views ---
  const camSection = [];
  if (cameras && Object.keys(cameras).length && onSelectCamera) {
    const camRow = el('div', { className: 'row' });
    const buttons = [];
    Object.entries(cameras).forEach(([id, cfg], idx) => {
      const b = el('button', { type: 'button', className: idx === 0 ? 'quiet active' : 'quiet', textContent: cfg.label || id });
      b.addEventListener('click', () => {
        buttons.forEach((x) => x.classList.toggle('active', x === b));
        onSelectCamera(id, cfg);
      });
      buttons.push(b);
      camRow.append(b);
    });
    camSection.push(el('h3', { textContent: 'Camera Views' }), camRow);
  }

  // --- Ray Tracing, Path Tracing & Scene Lights ---
  const ptSection = [];
  let ptCheckbox = null, ptWipeSlider = null, ptWipeOut = null, ptDenoiseInput = null, rtCheckbox = null;
  if (onPathTraceToggle) {
    const [ptRow, ptInput] = checkbox('Path tracing (WebGPU reference)', query.has('pt'));
    ptCheckbox = ptInput;
    const [wipeRow, wipeInp, wipeOut] = slider('Split-screen wipe (Raster ↔ PT)', { min: 0, max: 1, step: 0.01, value: 0, show: (v) => (v <= 0 ? 'full PT' : `${Math.round(v * 100)}%`) });
    const [denoiseRow, denoiseInp] = checkbox('Path-trace spatial denoiser', false);
    ptWipeSlider = wipeInp;
    ptWipeOut = wipeOut;
    ptDenoiseInput = denoiseInp;
    wipeInp.disabled = !ptInput.checked;
    denoiseInp.disabled = !ptInput.checked;

    wipeInp.addEventListener('input', () => {
      const v = +wipeInp.value;
      const pt = getPathTracer();
      if (pt && pt.setWipe) pt.setWipe(v);
      if (onWipeChange) onWipeChange(v);
    });
    denoiseInp.addEventListener('change', () => {
      const pt = getPathTracer();
      if (pt && pt.setDenoise) pt.setDenoise(denoiseInp.checked);
    });
    ptInput.addEventListener('change', async () => {
      ptInput.disabled = true;
      try {
        await onPathTraceToggle(ptInput.checked);
        const pt = getPathTracer();
        wipeInp.disabled = !pt;
        denoiseInp.disabled = !pt;
        if (pt) {
          if (pt.setWipe) pt.setWipe(+wipeInp.value);
          if (pt.setDenoise) pt.setDenoise(denoiseInp.checked);
        }
      } catch (err) {
        console.error(err);
        ptInput.checked = false;
        wipeInp.disabled = true;
        denoiseInp.disabled = true;
      } finally {
        ptInput.disabled = false;
      }
    });
    ptSection.push(ptRow, wipeRow, denoiseRow);
  }
  if (onRayTraceToggle) {
    const [rtRow, rtInput] = checkbox('Hybrid BVH RT Shadows + RTAO', !!getRayTracer());
    rtCheckbox = rtInput;
    rtInput.addEventListener('change', async () => {
      rtInput.disabled = true;
      try { await onRayTraceToggle(rtInput.checked); }
      catch (err) { console.error(err); rtInput.checked = false; }
      finally { rtInput.disabled = false; }
    });
    ptSection.push(rtRow);
  }
  if (onBakeLightmap) {
    const bakeBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Bake GPU Lightmap (VXGI)' });
    const bakeNote = el('p', { className: 'note', textContent: '' });
    bakeBtn.addEventListener('click', async () => {
      bakeBtn.disabled = true;
      bakeNote.textContent = 'Baking VXGI diffuse lightmap on WebGPU…';
      try {
        const res = await onBakeLightmap();
        bakeNote.textContent = res ? `Baked ${res.samples} samples (${res.meshes.length} meshes).` : 'Lightmap bake complete.';
      } catch (err) {
        console.error(err);
        bakeNote.textContent = `Bake failed: ${(err && err.message) || err}`;
      } finally {
        bakeBtn.disabled = false;
      }
    });
    ptSection.push(el('div', { className: 'row' }, bakeBtn), bakeNote);
  }
  if (onAreaLightToggle) {
    const [areaRow, areaInput] = checkbox('Area light (LTC RectAreaLight)', true);
    areaInput.addEventListener('change', () => onAreaLightToggle(areaInput.checked));
    ptSection.push(areaRow);
  }
  if (onSpotLightToggle) {
    const [spotRow, spotInput] = checkbox('Spot / Projector lights', true);
    spotInput.addEventListener('change', () => onSpotLightToggle(spotInput.checked));
    ptSection.push(spotRow);
  }
  if (onLoadGLB) {
    const glbInput = el('input', { type: 'file', accept: '.glb,.gltf', hidden: true });
    const loadBtn = el('button', { type: 'button', textContent: 'Load Local .glb' });
    const clearBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Clear .glb', disabled: true });
    const glbNote = el('p', { className: 'note', textContent: 'Drop a .glb/.gltf onto the viewport or click Load.' });
    loadBtn.addEventListener('click', () => glbInput.click());
    glbInput.addEventListener('change', async () => {
      const f = glbInput.files && glbInput.files[0];
      if (!f) return;
      loadBtn.disabled = true;
      glbNote.textContent = `Loading ${f.name}…`;
      try {
        const info = await onLoadGLB(f);
        glbNote.textContent = info ? `Loaded: ${f.name} (${info.meshes} meshes)` : `Loaded: ${f.name}`;
        clearBtn.disabled = false;
      } catch (err) {
        console.error(err);
        glbNote.textContent = `GLB error: ${(err && err.message) || err}`;
      } finally {
        loadBtn.disabled = false;
        glbInput.value = '';
      }
    });
    if (onClearGLB) {
      clearBtn.addEventListener('click', () => {
        onClearGLB();
        clearBtn.disabled = true;
        glbNote.textContent = 'Cleared custom .glb (default plinth restored).';
      });
    }
    ptSection.push(el('div', { className: 'row' }, loadBtn, ...(onClearGLB ? [clearBtn] : [])), glbInput, glbNote);
    if (onStudioRigToggle) {
      const [rigRow, rigInp] = checkbox('3-Point Studio Rim Rig (LTC)', false);
      rigInp.addEventListener('change', () => onStudioRigToggle(rigInp.checked));
      ptSection.push(rigRow);
    }
    if (onGLBTurntable) {
      const [spinRow, spinInp] = checkbox('GLB Turntable spin', false);
      spinInp.addEventListener('change', () => onGLBTurntable(spinInp.checked));
      ptSection.push(spinRow);
    }
    if (onGLBScale) {
      const [scRow, scInp] = slider('GLB Scale', { min: 0.25, max: 3.0, step: 0.05, value: 1.0, show: (v) => `${v.toFixed(2)}×` });
      scInp.addEventListener('input', () => onGLBScale(+scInp.value));
      ptSection.push(scRow);
    }
    if (onGLBHeight) {
      const [hRow, hInp] = slider('GLB Height offset', { min: -1.0, max: 2.0, step: 0.05, value: 0.0, show: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} m` });
      hInp.addEventListener('input', () => onGLBHeight(+hInp.value));
      ptSection.push(hRow);
    }
  }

  // --- Time & Atmosphere ---
  const formatHour = (v) => `${String(Math.floor(v) % 24).padStart(2, '0')}:${String(Math.floor((v % 1) * 60)).padStart(2, '0')}`;
  const [hourRow, hour, hourOut] = slider('Time of day', { min: 0, max: 24, step: 0.05, value: daylight.hour, show: formatHour });
  let pendingHour = null;
  hour.addEventListener('input', () => {
    if (pendingHour === null) {
      requestAnimationFrame(() => { daylight.setHour(pendingHour); pendingHour = null; });
    }
    pendingHour = +hour.value;
  });
  const quickHours = el('div', { className: 'row' });
  for (const [label, h] of [['Day', 14.3], ['Dusk', 17.7], ['Night', 0.5]]) {
    const b = el('button', { type: 'button', className: 'quiet', textContent: label });
    b.addEventListener('click', () => { daylight.setHour(h); hour.value = h; hourOut.textContent = formatHour(h); });
    quickHours.append(b);
  }
  const startDay = query.has('day') ? +query.get('day') : 0;
  const [dayRow, day] = select('Day cycle length', CONTROLS.days, CONTROLS.days.some(([, m]) => m === startDay) ? startDay : 0);
  day.addEventListener('change', () => daylight.setRate(+day.value));

  const atmosRows = [hourRow, quickHours, dayRow];
  let weatherSel = null, cloudsCheck = null, windSlider = null, windOut = null, windDirSlider = null, windDirOut = null, vfSlider = null, vfOut = null, fsSlider = null, fsOut = null, fnSlider = null, fnOut = null;
  const compassOf = (deg) => {
    const dirs = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
    const norm = ((deg % 360) + 360) % 360;
    return `${Math.round(norm)}° ${dirs[Math.round(norm / 45) % 8]}`;
  };
  const currentWindDeg = () => ((Math.atan2(ctx.wind.toward.value.y, ctx.wind.toward.value.x) * 180) / Math.PI + 360) % 360;

  if (weather) {
    const [weatherRow, ws] = select('Weather', weather.kinds.map((k) => [k[0].toUpperCase() + k.slice(1), k]), weather.name);
    weatherSel = ws;
    ws.addEventListener('change', () => weather.set(ws.value));
    atmosRows.push(weatherRow);
  }
  if (sky && sky.uniforms && sky.uniforms.clouds) {
    const [cloudsRow, cc] = checkbox('Clouds', sky.uniforms.clouds.value > 0.5);
    cloudsCheck = cc;
    cc.addEventListener('change', () => {
      sky.uniforms.clouds.value = cc.checked ? 1 : 0;
      sky.environment(true);
    });
    atmosRows.push(cloudsRow);
  }
  if (onWindChange) {
    const [windRow, wi, wo] = slider('Wind strength', { min: 0, max: 2, step: 0.05, value: ctx.wind.strength.value, show: (v) => `${v.toFixed(2)}×` });
    windSlider = wi; windOut = wo;
    wi.addEventListener('input', () => onWindChange(+wi.value));
    atmosRows.push(windRow);

    const [dirRow, di, dOut] = slider('Wind direction', { min: 0, max: 360, step: 5, value: Math.round(currentWindDeg()), show: compassOf });
    windDirSlider = di; windDirOut = dOut;
    di.addEventListener('input', () => {
      const deg = +di.value;
      const rad = (deg * Math.PI) / 180;
      setWind({ toward: [Math.cos(rad), Math.sin(rad)], context: ctx });
      if (onWindDirectionChange) onWindDirectionChange(deg);
    });
    atmosRows.push(dirRow);
  }
  if (post.volumetricFog && post.volumetricFog.intensity) {
    const [vfRow, vfi, vfo] = slider('3D Volumetric fog', { min: 0, max: 2.5, step: 0.05, value: post.volumetricFog.intensity.value, show: (v) => `${v.toFixed(2)}×` });
    vfSlider = vfi; vfOut = vfo;
    vfi.addEventListener('input', () => { post.volumetricFog.intensity.value = +vfi.value; });
    atmosRows.push(vfRow);
  }
  if (sky && sky.uniforms && sky.uniforms.fogScale) {
    const [fsRow, fsi, fso] = slider('Height fog density', { min: 0, max: 4, step: 0.05, value: sky.uniforms.fogScale.value, show: (v) => `${v.toFixed(2)}×` });
    fsSlider = fsi; fsOut = fso;
    fsi.addEventListener('input', () => { sky.uniforms.fogScale.value = +fsi.value; });
    atmosRows.push(fsRow);
  }
  if (sky && sky.uniforms && sky.uniforms.fogNoise) {
    const [fnRow, fni, fno] = slider('Fog wind turbulence', { min: 0, max: 1, step: 0.05, value: sky.uniforms.fogNoise.value, show: (v) => `${Math.round(v * 100)}%` });
    fnSlider = fni; fnOut = fno;
    fni.addEventListener('input', () => { sky.uniforms.fogNoise.value = +fni.value; });
    atmosRows.push(fnRow);
  }

  // --- Live Coloration & Look Presets ---
  const [exposureRow, exposure, exposureOut] = slider('Exposure (× hour)', { min: 0.5, max: 2.0, step: 0.05, value: daylight.exposure, show: (v) => `${v.toFixed(2)}×` });
  exposure.addEventListener('input', () => daylight.setExposure(+exposure.value));

  const colorRows = [exposureRow];
  if (autoExposure) {
    const [aeRow, aeInput] = checkbox('Auto-exposure (eye adaptation)', autoExposure.enabled);
    aeInput.addEventListener('change', () => autoExposure.setEnabled(aeInput.checked));
    colorRows.push(aeRow);
  }

  const [bloomRow, bloomGain, bloomOut] = slider('Bloom strength (× hour)', { min: 0, max: 3, step: 0.05, value: ctx.hourly.bloomGain.value, show: (v) => `${v.toFixed(2)}×` });
  bloomGain.addEventListener('input', () => { ctx.hourly.bloomGain.value = +bloomGain.value; });
  const [gradeRow, grade, gradeOut] = slider('3D LUT intensity', { min: 0, max: 1, step: 0.05, value: post.gradeAmount.value, show: (v) => `${Math.round(v * 100)}%` });
  grade.addEventListener('input', () => { post.gradeAmount.value = +grade.value; });
  const [gradeModeRow, gradeMode] = select('3D LUT preset', [['Auto (by hour)', ''], ...GRADE_NAMES.map((g) => [g[0].toUpperCase() + g.slice(1), g])], daylight.gradeOverride || '');
  gradeMode.addEventListener('change', () => { if (daylight.setGradeOverride) daylight.setGradeOverride(gradeMode.value || null); });
  colorRows.push(bloomRow, gradeRow, gradeModeRow);

  // Live parametric grading sliders
  const lg = ctx.liveGrade;
  const gradeSliders = [];
  const addGradeSlider = (label, key, min, max, step, show) => {
    const [r, inp, out] = slider(label, { min, max, step, value: lg[key].value, show });
    inp.addEventListener('input', () => { lg[key].value = +inp.value; });
    gradeSliders.push({ key, inp, out, show });
    return r;
  };

  const syncAllLiveUI = () => {
    hour.value = daylight.hour; hourOut.textContent = formatHour(daylight.hour);
    exposure.value = daylight.exposure; exposureOut.textContent = `${daylight.exposure.toFixed(2)}×`;
    bloomGain.value = ctx.hourly.bloomGain.value; bloomOut.textContent = `${ctx.hourly.bloomGain.value.toFixed(2)}×`;
    grade.value = post.gradeAmount.value; gradeOut.textContent = `${Math.round(post.gradeAmount.value * 100)}%`;
    gradeMode.value = daylight.gradeOverride || '';
    if (weatherSel && weather) weatherSel.value = weather.name;
    if (cloudsCheck && sky && sky.uniforms && sky.uniforms.clouds) cloudsCheck.checked = sky.uniforms.clouds.value > 0.5;
    if (windSlider) { windSlider.value = ctx.wind.strength.value; windOut.textContent = `${ctx.wind.strength.value.toFixed(2)}×`; }
    if (windDirSlider) { const d = Math.round(currentWindDeg()); windDirSlider.value = d; windDirOut.textContent = compassOf(d); }
    if (vfSlider && post.volumetricFog) { vfSlider.value = post.volumetricFog.intensity.value; vfOut.textContent = `${post.volumetricFog.intensity.value.toFixed(2)}×`; }
    if (fsSlider && sky && sky.uniforms.fogScale) { fsSlider.value = sky.uniforms.fogScale.value; fsOut.textContent = `${sky.uniforms.fogScale.value.toFixed(2)}×`; }
    if (fnSlider && sky && sky.uniforms.fogNoise) { fnSlider.value = sky.uniforms.fogNoise.value; fnOut.textContent = `${Math.round(sky.uniforms.fogNoise.value * 100)}%`; }
    for (const s of gradeSliders) { s.inp.value = lg[s.key].value; s.out.textContent = s.show(lg[s.key].value); }
  };

  // --- Look Themes & Preset Export/Import/Share ---
  const [themeRow, themeSel] = select('Look Theme', [['— Select Theme —', ''], ...Object.entries(LOOK_THEMES).map(([id, t]) => [t.name, id])], '');
  const lookStatus = el('p', { className: 'note', textContent: 'Apply a curated theme or export/import portable Look JSON.' });
  themeSel.addEventListener('change', () => {
    if (!themeSel.value) return;
    const applied = applyLookPreset(themeSel.value, { daylight, weather, sky, post, onWindChange, context: ctx });
    syncAllLiveUI();
    lookStatus.textContent = `Theme: ${applied.name} — ${applied.description || ''}`;
  });
  const exportBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Export JSON' });
  const importInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const importBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Import JSON' });
  const shareBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Copy Link' });
  exportBtn.addEventListener('click', () => {
    const presetObj = serializeLook({ name: themeSel.value ? LOOK_THEMES[themeSel.value].name : 'Custom Look', daylight, weather, sky, post, context: ctx });
    const blob = new Blob([JSON.stringify(presetObj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `look-preset-${Date.now()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    lookStatus.textContent = 'Exported Look Preset JSON.';
  });
  importBtn.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', async () => {
    const f = importInput.files && importInput.files[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      applyLookPreset(parsed, { daylight, weather, sky, post, onWindChange, context: ctx });
      syncAllLiveUI();
      themeSel.value = '';
      lookStatus.textContent = `Imported: ${parsed.name || f.name}`;
    } catch (err) {
      lookStatus.textContent = `Import error: ${(err && err.message) || err}`;
    }
    importInput.value = '';
  });
  shareBtn.addEventListener('click', async () => {
    const presetObj = serializeLook({ name: 'Shared Look', daylight, weather, sky, post, context: ctx });
    const u = new URL(location.href);
    u.searchParams.set('look', encodeLookToParam(presetObj));
    try {
      await navigator.clipboard.writeText(u.toString());
      lookStatus.textContent = 'Copied shareable ?look= URL to clipboard!';
    } catch {
      lookStatus.textContent = `Share URL ready (${u.searchParams.get('look').length} chars).`;
    }
  });
  const lookSection = el('details', {}, el('summary', { textContent: 'Look Presets & Themes' }),
    themeRow,
    el('div', { className: 'row' }, exportBtn, importBtn, shareBtn),
    importInput,
    lookStatus,
  );

  const paramSection = el('details', {}, el('summary', { textContent: 'Coloration & Grading (Live)' }),
    addGradeSlider('Temperature (cool ↔ warm)', 'temperature', -1, 1, 0.02, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`),
    addGradeSlider('Tint (green ↔ magenta)', 'tint', -1, 1, 0.02, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`),
    addGradeSlider('Contrast', 'contrast', 0.5, 1.8, 0.02, (v) => `${v.toFixed(2)}`),
    addGradeSlider('Saturation', 'saturation', 0, 2, 0.02, (v) => `${Math.round(v * 100)}%`),
    addGradeSlider('Vibrance', 'vibrance', -1, 1, 0.02, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`),
    addGradeSlider('Shadows lift', 'lift', -0.15, 0.15, 0.005, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(3)}`),
    addGradeSlider('Midtones gamma', 'gamma', 0.6, 1.6, 0.02, (v) => `${v.toFixed(2)}`),
    addGradeSlider('Highlights gain', 'gain', 0.5, 1.8, 0.02, (v) => `${v.toFixed(2)}`),
  );

  // Custom `.cube` LUT upload
  const lutFile = el('input', { type: 'file', accept: '.cube' });
  const lutStatus = el('p', { className: 'note', textContent: 'Optional: load an Adobe .cube 3D LUT file.' });
  const clearLutBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Clear .cube LUT', disabled: true });
  const resetGradeBtn = el('button', { type: 'button', className: 'quiet', textContent: 'Reset Grading' });
  lutFile.addEventListener('change', async () => {
    const f = lutFile.files && lutFile.files[0];
    if (!f) return;
    try {
      const parsed = parseCubeLUT(await f.text());
      post.setCustomLUT(parsed.texture3D, parsed.size);
      lutStatus.textContent = `Loaded: ${parsed.title || f.name} (${parsed.size}³)`;
      clearLutBtn.disabled = false;
    } catch (err) {
      lutStatus.textContent = `LUT error: ${(err && err.message) || err}`;
    }
  });
  clearLutBtn.addEventListener('click', () => {
    post.setCustomLUT(null);
    lutFile.value = '';
    lutStatus.textContent = 'Reverted to hourly 3D LUTs.';
    clearLutBtn.disabled = true;
  });
  resetGradeBtn.addEventListener('click', () => {
    lg.reset();
    for (const s of gradeSliders) { s.inp.value = lg[s.key].value; s.out.textContent = s.show(lg[s.key].value); }
  });
  paramSection.append(
    el('label', {}, el('span', { textContent: 'Custom .cube LUT' }), lutFile),
    lutStatus,
    el('div', { className: 'row' }, clearLutBtn, resetGradeBtn),
  );

  // --- Camera FX, Auto-Scaler & Debug Views (Live) ---
  const fxRows = [];
  if (debugViews) {
    const labels = {
      lit: 'Lit (Final)',
      albedo: 'Albedo / Diffuse',
      normals: 'World Normals',
      metalrough: 'Metal (R) / Rough (G)',
      ao: 'AO / Clay',
      'sampler-heatmap': 'Sampler Budget Heatmap',
    };
    const [dvRow, dvSel] = select('Debug view mode', debugViews.modes.map((m) => [labels[m] || m, m]), debugViews.mode);
    dvSel.addEventListener('change', () => debugViews.setMode(dvSel.value));
    fxRows.push(dvRow);
  }
  if (autoScaler) {
    const [asRow, asCheck] = checkbox('Adaptive resolution auto-scaler', autoScaler.enabled);
    asCheck.addEventListener('change', () => autoScaler.setEnabled(asCheck.checked));
    const [fpsRow, fpsSel] = select('Auto-scaler target FPS', [['30 fps', 30], ['60 fps', 60], ['90 fps', 90], ['120 fps', 120]], autoScaler.targetFps);
    fpsSel.addEventListener('change', () => autoScaler.setTargetFps(+fpsSel.value));
    fxRows.push(asRow, fpsRow);
  }
  const [sharpRow, sharp] = slider('Sharpening (RCAS)', { min: 0, max: 2, step: 0.05, value: 2 - post.sharpness.value, show: (v) => (v <= 0 ? 'off' : `${Math.round((v / 2) * 100)}%`) });
  sharp.disabled = !upscale.fsr;
  sharp.addEventListener('input', () => { post.sharpness.value = 2 - +sharp.value; });
  fxRows.push(sharpRow);

  if (post.vxgiIntensity) {
    const [vxRow, vxSlider] = slider('Voxel GI bounce', { min: 0, max: 2, step: 0.05, value: post.vxgiIntensity.value, show: (v) => `${v.toFixed(2)}` });
    vxSlider.addEventListener('input', () => { post.vxgiIntensity.value = +vxSlider.value; });
    fxRows.push(vxRow);
  }
  if (post.godrays && post.godrays.strength) {
    const [grRow, grSlider] = slider('God rays strength', { min: 0, max: 2, step: 0.05, value: post.godrays.strength.value, show: (v) => `${v.toFixed(2)}` });
    grSlider.addEventListener('input', () => { post.godrays.strength.value = +grSlider.value; });
    fxRows.push(grRow);
  }
  if (post.dof) {
    const [fdRow, fdSlider] = slider('DoF focus distance', { min: 1, max: 40, step: 0.5, value: post.dof.focusDistance.value, show: (v) => `${v.toFixed(1)} m` });
    fdSlider.addEventListener('input', () => { post.dof.focusDistance.value = +fdSlider.value; });
    const [bkRow, bkSlider] = slider('DoF bokeh scale', { min: 0, max: 4, step: 0.1, value: post.dof.bokehScale.value, show: (v) => `${v.toFixed(1)}` });
    bkSlider.addEventListener('input', () => { post.dof.bokehScale.value = +bkSlider.value; });
    fxRows.push(fdRow, bkRow);
  }
  if (post.chromaticAberration) {
    const [caRow, caSlider] = slider('Chromatic aberration', { min: 0, max: 2, step: 0.05, value: post.chromaticAberration.value, show: (v) => `${v.toFixed(2)}` });
    caSlider.addEventListener('input', () => { post.chromaticAberration.value = +caSlider.value; });
    fxRows.push(caRow);
  }
  if (onFrameCapChange) {
    const [capRow, capSel] = select('Frame rate cap', CONTROLS.frameCaps.map((c) => [c ? `${c} fps` : 'None', c]), frameCap);
    capSel.addEventListener('change', () => onFrameCapChange(+capSel.value));
    fxRows.push(capRow);
  }
  if (mirror) {
    const [mirrorRow, mirrorCheck] = checkbox('Debug planar mirror buffer', false);
    mirrorCheck.addEventListener('change', () => { mirror.show.value = mirrorCheck.checked ? 1 : 0; });
    fxRows.push(mirrorRow);
  }

  // --- Pipeline / Quality Settings (applied on reload) ---
  const presetScale = (p) => (presets[p] ? presets[p].renderScale ?? 1 : 1);
  const [presetRow, preset] = select('Preset', Object.keys(presets).map((p) => [p[0].toUpperCase() + p.slice(1), p]), name);
  const [fsrRow, fsr] = select('Upscaling (FSR 1)', [['On', '1'], ['Off: native resolution', '0']], query.get('fsr') === '0' ? '0' : '1');
  const askedScale = query.has('scale') ? +query.get('scale') : null;
  const [scaleRow, scale] = slider('Render scale', { min: 0.25, max: 1, step: 0.01, value: askedScale ?? presetScale(name), show: (v) => `${Math.round(v * 100)}%` });
  let scaleMoved = askedScale !== null;
  scale.addEventListener('input', () => { scaleMoved = true; });
  const syncScaleDisabled = () => { scale.disabled = fsr.value === '0'; };
  fsr.addEventListener('change', syncScaleDisabled);
  syncScaleDisabled();
  preset.addEventListener('change', () => {
    if (!scaleMoved) { scale.value = presetScale(preset.value); scale.dispatchEvent(new Event('input')); scaleMoved = false; }
  });
  const [toneRow, tone] = select('Tone mapping', [['ACES Filmic', ''], ['AgX', 'agx']], query.get('tone') === 'agx' ? 'agx' : '');
  const [resRow, res] = slider('Pixel ratio scale', { min: 0.5, max: 2, step: 0.05, value: resolutionScale, show: (v) => `${v.toFixed(2)}×` });

  const groups = new Map(), picks = [];
  for (const s of settings) {
    const [row, pick] = select(s.label, [['Preset\'s', ''], ...s.options.map(([label]) => [label, optionId(label)])], query.get(`g.${s.key}`) || '');
    picks.push([s, pick]);
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(row);
  }
  const syncPresetLabels = () => {
    for (const [s, pick] of picks) {
      const now = currentOption(s, presets[preset.value] || {});
      pick.options[0].textContent = `Preset's${now ? ` (${now})` : ''}`;
    }
  };
  preset.addEventListener('change', syncPresetLabels);
  syncPresetLabels();

  const apply = el('button', { type: 'button', textContent: 'Apply (reloads)' });
  const reset = el('button', { type: 'button', className: 'quiet', textContent: 'Reset' });
  apply.addEventListener('click', () => {
    const q = new URLSearchParams(location.search);
    const set = (k, v) => (v === null || v === '' ? q.delete(k) : q.set(k, v));
    set('quality', preset.value);
    set('fsr', fsr.value === '0' ? '0' : null);
    set('scale', fsr.value !== '0' && scaleMoved && +scale.value !== presetScale(preset.value) ? scale.value : null);
    set('tone', tone.value || null);
    set('res', Math.abs(+res.value - 1) > 1e-3 ? (+res.value).toFixed(2) : null);
    set('time', daylight.hour.toFixed(2));
    if (ptCheckbox) set('pt', ptCheckbox.checked ? '1' : null);
    for (const [s, pick] of picks) set(`g.${s.key}`, pick.value || null);
    location.search = q.toString();
  });
  reset.addEventListener('click', () => {
    const q = new URLSearchParams(location.search);
    for (const k of [...q.keys()]) {
      if (['quality', 'fsr', 'scale', 'tone', 'res', 'sharp', 'rcas', 'pt', 'ao', 'reflect', 'look', 'vxgi'].includes(k) || k.startsWith('g.')) q.delete(k);
    }
    location.search = q.toString();
  });

  const pipelineDetails = el('details', {}, el('summary', { textContent: 'Pipeline & Quality (On Reload)' }),
    presetRow, fsrRow, scaleRow, toneRow, resRow,
    ...[...groups].flatMap(([title, list]) => [el('h3', { textContent: title }), ...list]),
    el('p', { className: 'note', textContent: 'Contact shadows require GTAO. Shadow-map god rays require single-cascade sun.' }),
    el('div', { className: 'row' }, apply, reset),
  );

  const readout = el('div', { className: 'readout', textContent: '…' });
  panel.append(
    el('h3', { textContent: 'Performance & Doctor' }), readout,
    ...camSection,
    el('h3', { textContent: 'Ray Tracing & Lights' }), ...ptSection,
    lookSection,
    el('h3', { textContent: 'Time & Atmosphere' }), ...atmosRows,
    el('h3', { textContent: 'Exposure, Bloom & LUT' }), ...colorRows,
    paramSection,
    el('details', {}, el('summary', { textContent: 'Camera FX & Debug (Live)' }), ...fxRows),
    pipelineDetails,
    el('p', { className: 'note', textContent: `Press ${CONTROLS.key} to toggle this panel.` }),
  );

  // Cached sampler doctor summary (re-inspected gently every few seconds)
  let samplerSummary = null, lastInspect = 0;
  let times = [], last = performance.now(), since = last, rafId = 0;
  const tick = (now) => {
    times.push(now - last);
    last = now;
    if (now - since >= CONTROLS.every) {
      since = now;
      if (!panel.hidden) {
        const sorted = [...times].sort((a, b) => a - b);
        const avg = times.reduce((s, t) => s + t, 0) / Math.max(1, times.length);
        const worst = sorted[Math.max(0, Math.floor(sorted.length * 0.99) - 1)] || avg;
        const i = renderer.info.render, c = renderer.domElement;
        const activeScale = autoScaler ? autoScaler.scale : upscale.scale;
        const w = Math.round(c.width * activeScale), h = Math.round(c.height * activeScale);
        if (!hour.matches(':active') && pendingHour === null) {
          hour.value = daylight.hour;
          hourOut.textContent = formatHour(daylight.hour);
        }
        if (scene && now - lastInspect > 3000) {
          lastInspect = now;
          samplerSummary = inspectMaterials(scene);
        }
        const pt = getPathTracer();
        const rt = getRayTracer();
        const zone = getActiveZone();
        const modeLine = pt
          ? `PATH TRACED · ${pt.stage} · ${Math.round(pt.samples)} spp`
          : `${name}${rt ? ' + BVH RT' : ''} · ${backend} · ${w}×${h}`;
        const lines = [
          `${avg.toFixed(1)} ms avg · ${(1000 / Math.max(0.1, avg)).toFixed(0)} fps`,
          `${worst.toFixed(1)} ms slowest 1%`,
          `${i.drawCalls} draw calls · ${(i.triangles / 1e6).toFixed(2)}M tris`,
          modeLine,
          `${activeScale < 1 ? `FSR 1 (${Math.round(activeScale * 100)}%)` : 'native'} → ${c.width}×${c.height}${zone ? ` · ${zone}` : ''}`,
        ];
        if (samplerSummary) {
          lines.push(`samplers: max ${samplerSummary.maxEstimated}/${samplerSummary.limit} (${samplerSummary.ok ? 'OK' : `${samplerSummary.overBudget} OVER`})`);
        }
        if (settingsChanged.length) lines.push(`changed: ${settingsChanged.join(', ')}`);
        readout.textContent = lines.join('\n');
      }
      times = times.slice(-240);
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  return {
    panel,
    toggle,
    syncHour() { hour.value = daylight.hour; hourOut.textContent = formatHour(daylight.hour); },
    syncAllLiveUI,
    setPathTracingChecked(on) {
      if (ptCheckbox) ptCheckbox.checked = !!on;
      if (ptWipeSlider) ptWipeSlider.disabled = !on;
      if (ptDenoiseInput) ptDenoiseInput.disabled = !on;
      if (!on && ptWipeSlider && ptWipeOut) { ptWipeSlider.value = 0; ptWipeOut.textContent = 'full PT'; }
    },
    setWipeValue(v) {
      if (ptWipeSlider && ptWipeOut) {
        ptWipeSlider.value = v;
        ptWipeOut.textContent = v <= 0 ? 'full PT' : `${Math.round(v * 100)}%`;
      }
    },
    setRayTracingChecked(on) { if (rtCheckbox) rtCheckbox.checked = !!on; },
    dispose() { cancelAnimationFrame(rafId); gear.remove(); panel.remove(); },
  };
}
