// Quality presets and declarative SETTINGS table for the WebGPU lighting & post-processing stack.
// Presets follow AMD FSR 1 scales: 0.5 (low), 0.59 (medium), 0.67 (high), 1.0 (ultra).

// GTAO configurations. `scale` multiplies the render scale, so half resolution shades a quarter of the pixels.
const AO = {
  half8: { scale: 0.5, samples: 8, radius: 0.6, amount: 0.45 },
  half16Temporal: { scale: 0.5, samples: 16, radius: 0.7, amount: 0.5, temporal: true },
  full16: { scale: 1, samples: 16, radius: 0.7, amount: 0.5 },
  full16Temporal: { scale: 1, samples: 16, radius: 0.7, amount: 0.5, temporal: true },
};

export const QUALITY_PRESETS = {
  low: {
    pixelRatio: 1,
    renderScale: 0.5,
    textures: '1k',
    anisotropy: 2,
    parallax: 0,
    tilingBreak: false,
    wind: false,
    detail: true,
    ao: false,
    ssgi: false,
    ssr: false,
    godrays: false,
    bloom: true,
    lensflare: false,
    dof: false,
    chromaticAberration: false,
    aa: 'none',
    msaa: true,
    reflect: false,
    skySpecular: false,
    shadowMap: 1024,
    shadowReach: 70,
    cascades: 1,
    contact: false,
    fog: true,
    volumetricFog: false,
    dust: 0,
    clouds: false,
    probes: [10, 2, 10],
    lampLights: { dynamic: 2, baked: 0 },
    grain: false,
    motionBlur: false,
  },
  medium: {
    pixelRatio: 1.25,
    renderScale: 0.59,
    textures: '1k',
    anisotropy: 4,
    parallax: 8,
    tilingBreak: true,
    wind: true,
    detail: true,
    ao: AO.half8,
    ssgi: false,
    ssr: false,
    godrays: false,
    bloom: true,
    lensflare: false,
    dof: false,
    chromaticAberration: false,
    aa: 'fxaa',
    msaa: true,
    reflect: false,
    skySpecular: true,
    shadowMap: 1536,
    shadowReach: 150,
    cascades: 2,
    shadowSplit: 22,
    shadowFar: 150,
    contact: { scale: 0.5, quality: 0.35 },
    fog: true,
    volumetricFog: { scale: 0.4, blur: 2.0, intensity: 1.0 },
    dust: 0.5,
    clouds: true,
    probes: [14, 3, 14],
    lampLights: { dynamic: 2, baked: 2 },
    grain: true,
    motionBlur: false,
  },
  high: {
    pixelRatio: 1.5,
    renderScale: 0.67,
    textures: '2k',
    anisotropy: 16,
    parallax: 16,
    tilingBreak: true,
    wind: true,
    detail: true,
    // Full-resolution GTAO was the largest single cost in the frame; TRAA hides the half-resolution upsample.
    ao: AO.half16Temporal,
    ssgi: false,
    ssr: false,
    godrays: { mode: 'screen', strength: 0.55 },
    bloom: true,
    lensflare: false,
    dof: false,
    chromaticAberration: false,
    aa: 'traa',
    msaa: false,
    reflect: { scale: 0.5 },
    skySpecular: true,
    shadowMap: 2048,
    shadowReach: 200,
    cascades: 2,
    shadowSplit: 25,
    shadowFar: 200,
    contact: { scale: 1, quality: 0.5 },
    fog: true,
    volumetricFog: { scale: 0.5, blur: 2.0, intensity: 1.0 },
    dust: 1,
    clouds: true,
    probes: [20, 4, 20],
    lampLights: { dynamic: 6, baked: 4 },
    grain: true,
    motionBlur: false,
  },
};

QUALITY_PRESETS.ultra = { ...QUALITY_PRESETS.high, renderScale: 1, cascades: 3, ao: AO.full16Temporal };

const H = QUALITY_PRESETS.high;
const M = QUALITY_PRESETS.medium;

/** Declarative graphics settings table (used for URL overrides `?g.<key>=<option>` or UI panels). */
export const SETTINGS = [
  { key: 'shadowMap', group: 'Shadows', label: 'Shadow map size', options: [['1024', { shadowMap: 1024 }], ['1536', { shadowMap: 1536 }], ['2048', { shadowMap: 2048 }], ['4096', { shadowMap: 4096 }]] },
  { key: 'cascades', group: 'Shadows', label: 'Shadow cascades', options: [['One map', { cascades: 1 }], ['Two cascades', { cascades: 2, shadowSplit: H.shadowSplit }], ['Three cascades', { cascades: 3, shadowSplit: H.shadowSplit }], ['Four cascades', { cascades: 4, shadowSplit: H.shadowSplit }]] },
  { key: 'shadowFar', group: 'Shadows', label: 'Shadow distance', options: [['70 m', { shadowReach: 70, shadowFar: 70 }], ['150 m', { shadowReach: 150, shadowFar: 150 }], ['200 m', { shadowReach: 200, shadowFar: 200 }], ['300 m', { shadowReach: 300, shadowFar: 300 }]] },
  { key: 'contact', group: 'Shadows', label: 'Contact shadows', options: [['Off', { contact: false }], ['Half resolution', { contact: M.contact }], ['Full resolution', { contact: H.contact }]] },
  { key: 'ao', group: 'Lighting', label: 'Ambient occlusion (GTAO)', options: [['Off', { ao: false }], ['Half resolution, 8 samples', { ao: AO.half8 }], ['Half resolution, 16 samples, temporal', { ao: AO.half16Temporal }], ['Full, 16 samples', { ao: AO.full16 }], ['Full, 16 samples, temporal', { ao: AO.full16Temporal }]] },
  { key: 'raytracing', group: 'Lighting', label: 'Hybrid BVH ray tracing', options: [['Off', { raytracing: false }], ['RT Shadows + RTAO', { raytracing: { shadowSamples: 2, aoSamples: 4 } }]] },
  { key: 'ssgi', group: 'Lighting', label: 'Global illumination (SSGI)', options: [['Off', { ssgi: false }], ['Half resolution', { ssgi: { scale: 0.5, slices: 1, steps: 8, intensity: 4 } }], ['Full resolution', { ssgi: { scale: 1, slices: 2, steps: 12, intensity: 6 } }], ['Denoised', { ssgi: { scale: 0.5, slices: 1, steps: 10, intensity: 5, denoise: true } }]] },
  { key: 'vxgi', group: 'Lighting', label: 'Voxel GI (VXGI)', options: [['Off', { vxgi: false }], ['64³ Voxels', { vxgi: { resolution: 64, coneCount: 3, intensity: 1.2 } }], ['128³ Voxels', { vxgi: { resolution: 128, coneCount: 4, intensity: 1.35 } }]] },
  { key: 'lamps', group: 'Lighting', label: 'Dynamic point light pool', options: [['2', { lampLights: { dynamic: 2, baked: 0 } }], ['4', { lampLights: M.lampLights }], ['10', { lampLights: H.lampLights }], ['16', { lampLights: { dynamic: 10, baked: 6 } }]] },
  { key: 'skySpecular', group: 'Lighting', label: 'Sky specular reflection', options: [['Off', { skySpecular: false }], ['On', { skySpecular: true }]] },
  { key: 'reflect', group: 'Reflections', label: 'Planar reflection', options: [['Off', { reflect: false }], ['Half resolution', { reflect: { scale: 0.5 } }], ['Full resolution', { reflect: { scale: 1 } }]] },
  { key: 'ssr', group: 'Reflections', label: 'Screen-space reflections (SSR)', options: [['Off', { ssr: false }], ['Half resolution', { ssr: { scale: 0.5, quality: 0.4, maxDistance: 12 } }], ['Full resolution', { ssr: { scale: 1, quality: 0.65, maxDistance: 20 } }], ['Stochastic GGX + Denoise', { ssr: { scale: 0.5, quality: 0.5, maxDistance: 18, stochastic: true, denoise: true } }]] },
  { key: 'fog', group: 'Atmosphere', label: 'Height fog', options: [['Off', { fog: false }], ['On', { fog: true }]] },
  { key: 'volumetricFog', group: 'Atmosphere', label: '3D Volumetric fog', options: [['Off', { volumetricFog: false }], ['Half resolution', { volumetricFog: { scale: 0.5, blur: 2.0, intensity: 1.0 } }], ['High resolution', { volumetricFog: { scale: 0.75, blur: 1.5, intensity: 1.0 } }]] },
  { key: 'godrays', group: 'Atmosphere', label: 'Volumetric god rays', options: [['Off', { godrays: false }], ['Screen-space shafts', { godrays: { mode: 'screen', strength: 0.55 } }], ['Shadow-map raymarched', { godrays: { mode: 'shadow', strength: 0.65 } }]] },
  { key: 'dust', group: 'Atmosphere', label: 'Airborne dust', options: [['Off', { dust: 0 }], ['Half', { dust: 0.5 }], ['Full', { dust: 1 }]] },
  { key: 'clouds', group: 'Atmosphere', label: 'Clouds', options: [['Off', { clouds: false }], ['On', { clouds: true }]] },
  { key: 'aa', group: 'Post effects', label: 'Anti-aliasing', options: [['None', { aa: 'none', msaa: false }], ['4× MSAA', { aa: 'none', msaa: true }], ['FXAA + 4× MSAA', { aa: 'fxaa', msaa: true }], ['SMAA', { aa: 'smaa', msaa: false }], ['Temporal (TRAA)', { aa: 'traa', msaa: false }], ['Temporal Upscale (TAAU)', { aa: 'taau', msaa: false }]] },
  { key: 'bloom', group: 'Post effects', label: 'Bloom', options: [['Off', { bloom: false }], ['On', { bloom: true }]] },
  { key: 'lensflare', group: 'Post effects', label: 'Lens flare', options: [['Off', { lensflare: false }], ['On', { lensflare: { threshold: 0.6, ghostSamples: 4 } }]] },
  { key: 'dof', group: 'Post effects', label: 'Depth of field (Bokeh)', options: [['Off', { dof: false }], ['On', { dof: { focusDistance: 12, focalLength: 10, bokehScale: 1.5 } }]] },
  { key: 'chromaticAberration', group: 'Post effects', label: 'Chromatic aberration', options: [['Off', { chromaticAberration: false }], ['Subtle', { chromaticAberration: { strength: 0.35 } }], ['Strong', { chromaticAberration: { strength: 0.9 } }]] },
  { key: 'motionBlur', group: 'Post effects', label: 'Motion blur', options: [['Off', { motionBlur: false }], ['On', { motionBlur: true }]] },
  { key: 'grain', group: 'Post effects', label: 'Film grain', options: [['Off', { grain: false }], ['On', { grain: true }]] },
  { key: 'anisotropy', group: 'Textures and shaders', label: 'Anisotropic filtering', options: [['Off (1×)', { anisotropy: 1 }], ['2×', { anisotropy: 2 }], ['4×', { anisotropy: 4 }], ['8×', { anisotropy: 8 }], ['16×', { anisotropy: 16 }]] },
  { key: 'textures', group: 'Textures and shaders', label: 'Texture size', options: [['1K', { textures: '1k' }], ['2K', { textures: '2k' }]] },
  { key: 'parallax', group: 'Textures and shaders', label: 'Parallax occlusion', options: [['Off', { parallax: 0 }], ['8 steps', { parallax: 8 }], ['16 steps', { parallax: 16 }]] },
  { key: 'tilingBreak', group: 'Textures and shaders', label: 'Tiling break', options: [['Off', { tilingBreak: false }], ['On', { tilingBreak: true }]] },
  { key: 'wind', group: 'Detail', label: 'Wind animation', options: [['Off', { wind: false }], ['On', { wind: true }]] },
];

/** Canonical slug for an option label, used in `?g.<key>=<optionId>`. */
export const optionId = (label) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const UNSET = {
  cascades: 1, motionBlur: false, skySpecular: true, contact: false, reflect: false, raytracing: false,
  volumetricFog: false, ssgi: false, vxgi: false, ssr: false, godrays: false, lensflare: false, dof: false, chromaticAberration: false, shadowFar: undefined,
};

/** Applies `?g.<key>=<optionId>` overrides from `query` onto `preset`. Returns `{ quality, changed }`. */
export function withSettings(preset, query, settings = SETTINGS) {
  const quality = { ...preset };
  const changed = [];
  if (query) {
    for (const s of settings) {
      const want = query.get(`g.${s.key}`);
      if (want === null) continue;
      const option = s.options.find(([label]) => optionId(label) === want);
      if (!option) continue;
      Object.assign(quality, option[1]);
      changed.push(s.key);
    }
  }
  if (quality.cascades > 1) {
    quality.shadowFar = quality.shadowFar || quality.shadowReach;
    quality.shadowSplit = quality.shadowSplit || H.shadowSplit;
  }
  return { quality, changed };
}

/** Returns the matching option label for setting `s` under `quality`, or null. */
export function currentOption(s, quality) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const valueOf = (k) => (k in quality ? quality[k] : UNSET[k]);
  const hit = s.options.find(([, set]) => Object.entries(set).every(([k, v]) => same(valueOf(k), v)));
  return hit ? hit[0] : null;
}
