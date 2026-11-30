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
  shaft: 10, sunset: 7, nightfall: 8, storm: 8, timeofday: 8, weather: 6, looks: 8,
  godrays: 5.5, pathtrace: 5, bloom: 4.5, reflections: 5, stack: 5.5, dof: 4.5, aa: 4, film: 4.5, ticker: 7,
  tiers: 5, dropin: 6, diagnostics: 4.5, endplate: 9,
};

const LOOK_IDS = ['golden-hour', 'noir-chiaroscuro', 'anime-cel-bright', 'bioluminescent-twilight'];
const LOOK_NAMES = { 'golden-hour': 'Golden Hour', 'noir-chiaroscuro': 'Noir Chiaroscuro', 'anime-cel-bright': 'Anime Cel Bright', 'bioluminescent-twilight': 'Bioluminescent Twilight' };

/**
 * Overlay spec per shot. `live(u)` returns slider states from the shot's own progress u (0..1 over the
 * whole shot), so a trimmed segment still labels exactly what the plate shows.
 */
export const OVERLAYS = {
  // The Room. `title` is the second the title card starts; the slider comes up once the card has gone.
  // The hour formulas repeat the drivers in shots.mjs.
  shaft: {
    // The title sits in the lower third: the bust is in the middle of this frame.
    kind: 'live', title: 1.3, titleAt: 0.76, chapter: 'Live lighting',
    live: (u) => { const k = 1 - Math.pow(1 - u, 1.6); return [{ label: 'Time of day', value: hhmm(15.5 + k * 1.8), t: k }]; },
    caption: 'Volumetric god rays, raymarched through the sun\u2019s shadow map.',
  },
  sunset: {
    kind: 'live', chapter: 'Live lighting',
    live: (u) => [{ label: 'Time of day', value: hhmm(16.65 + u * 0.67), t: u }],
    caption: 'Shafts, shadows, bounce light and exposure follow the sun. No reloads.',
  },
  nightfall: {
    kind: 'live', chapter: 'Live lighting',
    live: (u) => { const k = sine(Math.min(1, u * 1.12)); return [{ label: 'Time of day', value: hhmm(18.1 + k * 3.4), t: k }]; },
    caption: 'After sundown the practicals take over: IES desk lamp, oil flame, moonlight.',
  },
  storm: {
    kind: 'live', chapter: 'Live lighting',
    live: (u) => [{ label: 'Storm', value: u < 0.04 ? 'Off' : 'Rolling in', t: Math.min(1, Math.max(0, (u - 0.04) * 3)) }],
    caption: 'Rain, wet surfaces, puddle ripples and lightning, switched on live.',
  },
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

  godrays: {
    kind: 'wipe', chapter: 'The graphics menu', left: 'Off', right: 'On',
    group: 'Atmosphere', rows: [
      { label: 'Volumetric god rays', sub: 'Raymarched through the shadow map', a: 'Off', b: 'Shadow-map raymarched' },
      { label: '3D volumetric fog', sub: 'Lit by the sun and the lamps', a: 'Off', b: 'Half resolution' },
      { label: 'Airborne dust', a: 'Off', b: 'Full' },
    ],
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
      { label: 'Sky specular', a: 'Off', b: 'On' },
    ],
  },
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
      ['Atmosphere', 'Height fog', 'On'], ['Atmosphere', 'Clouds', 'On'],
      ['Shadows', 'Shadow cascades', 'Four'], ['Shadows', 'Shadow distance', '300 m'],
      ['Lighting', 'Hybrid BVH ray tracing', 'RT shadows + RTAO'], ['Lighting', 'Voxel GI (VXGI)', '128\u00b3 voxels'], ['Lighting', 'Dynamic point light pool', '16'],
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

// `mix` cross-dissolves from the previous segment over that many seconds (the previous plate keeps playing
// past its `out`, so its shot must be longer than the segment); `dipIn` dips through black at an act change.
export const CUTS = {
  master: [
    seg('shaft', 0, 9.5), seg('sunset', 0, 6.5, { mix: 0.5 }), seg('nightfall', 0, 8, { mix: 0.5 }),
    seg('storm', 0, 8, { dipIn: true }), seg('timeofday'), seg('weather'), seg('looks'),
    seg('godrays', 0, 5.5, { dipIn: true }), seg('pathtrace'), seg('reflections'), seg('bloom'), seg('stack'), seg('dof'), seg('aa'), seg('film'), seg('ticker'),
    seg('tiers', 0, 5, { dipIn: true }), seg('dropin'), seg('diagnostics'),
    seg('endplate', 0, 9, { dipIn: true }),
  ],
  x: [
    seg('shaft', 0, 8.5), seg('sunset', 0.5, 5.5, { mix: 0.5 }), seg('nightfall', 1, 7, { mix: 0.5 }),
    seg('storm', 0, 6, { dipIn: true }), seg('looks', 0, 6.5),
    seg('godrays', 0, 5, { dipIn: true }), seg('reflections', 0, 4.5), seg('pathtrace', 0, 4.5),
    seg('tiers', 0, 4.5, { dipIn: true }), seg('dropin'),
    seg('endplate', 0, 6, { dipIn: true }),
  ],
  github: [
    seg('shaft', 0, 7), seg('sunset', 1, 5, { mix: 0.4 }), seg('nightfall', 2, 6.5, { mix: 0.4 }),
    seg('storm', 1.2, 5.2), seg('reflections', 0.4, 4.4), seg('dropin', 0.5, 5.5), seg('endplate', 0, 3.5, { short: true }),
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
