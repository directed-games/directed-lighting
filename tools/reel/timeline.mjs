// Edit decision list for the reel: which plate plays when, and the overlay drawn over it.
// Shared by compose.html (draws frames) and compose.mjs (counts frames, encodes).
// Plate timing is in shot seconds (`in`/`out`), so cutdowns trim shots without changing what is shown.

export const FPS = 60;

const sine = (t) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)));
const hhmm = (h) => {
  const x = ((h % 24) + 24) % 24;
  return `${String(Math.floor(x)).padStart(2, '0')}:${String(Math.floor((x % 1) * 60)).padStart(2, '0')}`;
};

/** Shot lengths in seconds; must match tools/reel/shots.mjs. */
export const SHOT_SECONDS = {
  storm: 8, timeofday: 8, weather: 6, looks: 8, pathtrace: 5, bloom: 4.5, reflections: 5, stack: 5.5,
  breather: 3.5, dof: 4.5, aa: 4, film: 4.5, ticker: 7, tiers: 5, dropin: 6, diagnostics: 4.5, endplate: 9,
};

const LOOK_IDS = ['golden-hour', 'noir-chiaroscuro', 'anime-cel-bright', 'bioluminescent-twilight'];
const LOOK_NAMES = { 'golden-hour': 'Golden Hour', 'noir-chiaroscuro': 'Noir Chiaroscuro', 'anime-cel-bright': 'Anime Cel Bright', 'bioluminescent-twilight': 'Bioluminescent Twilight' };

/**
 * Overlay spec per shot. `live(u)` returns slider states from the shot's own progress u (0..1 over the
 * whole shot), so a trimmed segment still labels exactly what the plate shows.
 */
export const OVERLAYS = {
  storm: { kind: 'live', title: true, live: (u) => [{ label: 'Storm', value: u < 0.04 ? 'Off' : 'Rolling in', t: Math.min(1, Math.max(0, (u - 0.04) * 3)) }], liveFrom: 0.86 },
  timeofday: {
    kind: 'live', chapter: 'Live lighting',
    live: (u) => [{ label: 'Time of day', value: hhmm(16.6 + sine(u) * 8), t: sine(u) }],
    caption: 'Sun, sky, fog, exposure and grade follow the clock. No bakes, no reloads.',
  },
  weather: {
    kind: 'live', chapter: 'Live lighting',
    live: (u) => {
      const k = sine(Math.min(1, u * 1.15));
      return [
        { label: 'Cloud cover', value: `${Math.round(k * 62)} %`, t: k },
        { label: 'Wind', value: (0.25 + k * 1.75).toFixed(2), t: k },
      ];
    },
    caption: 'Weather blends; foliage, rain and fog lean with the wind.',
  },
  looks: {
    kind: 'live', chapter: 'Live lighting',
    live: (u) => {
      const seg = LOOK_IDS.length - 1;
      const x = Math.min(seg - 1e-6, u * seg);
      const i = Math.floor(x);
      const id = x - i < 0.64 ? LOOK_IDS[i] : LOOK_IDS[i + 1];
      return [{ label: 'Look', value: LOOK_NAMES[id], t: u }];
    },
    caption: '12 art-directed looks, from sunny-16 exteriors to cel and noir. Saved as JSON.',
  },

  pathtrace: {
    kind: 'wipe', chapter: 'The graphics menu', still: true,
    left: 'Real-time', right: 'Path-traced reference',
    group: 'Reference', rows: [{ label: 'Path tracer', sub: 'Ground truth for look-dev, same scene and lights', a: 'Raster', b: 'Traced' }],
  },
  bloom: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'Off', right: 'On',
    group: 'Post effects', rows: [{ label: 'Bloom', sub: 'Karis-filtered, firefly-safe', a: 'Off', b: 'On' }, { label: 'Lens flare', a: 'Off', b: 'On' }],
  },
  reflections: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'Off', right: 'On',
    group: 'Reflections', rows: [{ label: 'Planar reflection', a: 'Off', b: 'Full resolution' }, { label: 'Screen-space reflections', sub: 'Stochastic GGX, denoised', a: 'Off', b: 'Stochastic GGX' }],
  },
  stack: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'Off', right: 'On',
    group: 'Lighting + shadows', rows: [
      { label: 'Global illumination', sub: 'Screen-space GI', a: 'Off', b: 'Full resolution' },
      { label: 'Ambient occlusion', sub: 'GTAO', a: 'Off', b: 'Full, temporal' },
      { label: 'Contact shadows', a: 'Off', b: 'Full resolution' },
      { label: 'Shadow map size', a: '1024', b: '4096' },
      { label: 'Shadow cascades', a: 'One map', b: 'Three' },
      { label: 'Volumetric god rays', a: 'Off', b: 'Screen-space' },
      { label: 'Sky specular', a: 'Off', b: 'On' },
    ],
  },
  breather: { kind: 'plain' },
  dof: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'Off', right: 'On',
    group: 'Post effects', rows: [{ label: 'Depth of field', sub: 'Bokeh. Focus is a live uniform.', a: 'Off', b: 'On' }],
  },
  aa: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'None', right: 'TAAU', zoomTag: '2× zoom',
    group: 'Post effects', rows: [{ label: 'Anti-aliasing', sub: 'Also MSAA, FXAA, SMAA, TRAA', a: 'None', b: 'Temporal upscale' }],
  },
  film: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'Off', right: 'On',
    group: 'Post effects', rows: [{ label: 'Motion blur', a: 'Off', b: 'On' }, { label: 'Film grain', a: 'Off', b: 'On' }, { label: 'Chromatic aberration', a: 'Off', b: 'Subtle' }],
  },
  ticker: {
    kind: 'ticker', chapter: 'The graphics menu',
    rows: [
      ['Atmosphere', 'Height fog', 'On'], ['Atmosphere', '3D volumetric fog', 'High resolution'], ['Atmosphere', 'Airborne dust', 'Full'], ['Atmosphere', 'Clouds', 'On'],
      ['Lighting', 'Dynamic point light pool', '16'], ['Shadows', 'Shadow distance', '300 m'],
      ['Textures and shaders', 'Anisotropic filtering', '16×'], ['Textures and shaders', 'Texture size', '2K'],
      ['Textures and shaders', 'Parallax occlusion', '16 steps'], ['Textures and shaders', 'Tiling break', 'On'], ['Detail', 'Wind animation', 'On'],
    ],
  },
  tiers: { kind: 'tiers', chapter: 'Built to ship', bands: [['Low', '50 % scale'], ['Medium', '59 % scale'], ['High', '67 % scale'], ['Ultra', '100 % scale']] },
  dropin: {
    kind: 'wipe', chapter: 'Built to ship', left: 'Your game', right: 'With Directed Lighting',
    code: [
      ["import ", "{ createDirectedLighting }", " from ", "'directed-lighting'", ";"],
      [""],
      ["const ", "rig", " = ", "createDirectedLighting", "(renderer, scene, camera);"],
      ["rig", ".update(dt); ", "rig", ".render();"],
    ],
    notes: ['Your materials are left alone.', 'rig.setEnabled(false) gives the scene back.', 'rig.check() tells you what to fix.'],
  },
  diagnostics: { kind: 'diag', chapter: 'Built to ship', modes: ['Lit', 'False colour', 'Normals'], cuts: [0.34, 0.67] },
  endplate: { kind: 'end' },
};

const seg = (shot, inS = 0, outS = SHOT_SECONDS[shot], extra = {}) => ({ shot, in: inS, out: outS, ...extra });

export const CUTS = {
  master: [
    seg('storm'), seg('timeofday'), seg('weather'), seg('looks'),
    seg('pathtrace', 0, 5, { dipIn: true }), seg('bloom'), seg('reflections'), seg('stack'), seg('breather'), seg('dof'), seg('aa'), seg('film'), seg('ticker'),
    seg('tiers', 0, 5, { dipIn: true }), seg('dropin'), seg('diagnostics'),
    seg('endplate', 0, 9, { dipIn: true }),
  ],
  x: [
    seg('storm', 0, 7), seg('timeofday', 1.5, 7), seg('looks', 0, 6.5),
    seg('pathtrace', 0, 4.5, { dipIn: true }), seg('bloom', 0, 4), seg('reflections', 0, 4.5), seg('stack', 0, 5), seg('dof', 0, 4),
    seg('tiers', 0, 4.5, { dipIn: true }), seg('dropin'),
    seg('endplate', 0, 6, { dipIn: true }),
  ],
  github: [
    seg('storm', 1.2, 6.2), seg('timeofday', 2, 6), seg('bloom', 0.4, 4), seg('reflections', 0.4, 4.4), seg('dropin', 0.5, 5.5), seg('endplate', 0, 3.5, { short: true }),
  ],
};

/** Flattens a cut into frame ranges. */
export function layout(cut) {
  let start = 0;
  return CUTS[cut].map((s) => {
    const frames = Math.round((s.out - s.in) * FPS);
    const r = { ...s, start, frames };
    start += frames;
    return r;
  });
}

export const totalFrames = (cut) => layout(cut).reduce((n, s) => n + s.frames, 0);
