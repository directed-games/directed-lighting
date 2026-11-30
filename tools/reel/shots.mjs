// Shot list for the sizzle reel (see docs/superpowers/specs/2026-11-30-sizzle-reel-design.md).
//
// A shot renders one plate sequence per side. Wipe shots have sides A (off) and B (on) that differ only
// in their query; everything else (camera, clock, live drivers) is identical so the wipe is exact.
// `drive` and `setup` run inside the page and must be self-contained (they are sent as source).

import { ROOM_CAMERAS } from '../../demo/scenes/theRoomLayout.js';

export const FPS = 60;

// The Room's shaft, desk and bounce cameras, with a short push-in where a shot dollies.
const { shaft: SHAFT, desk: DESK } = ROOM_CAMERAS;
const push = (cam, k) => ({ pos: cam.pos.map((v, i) => v + (cam.target[i] - v) * k), target: cam.target });

// The Room, shot against the light. Its stock cameras see the window beam side-on; god rays are
// raymarched through the sun's shadow map and read strongest looking toward the window.
// CROSS: from the door side, the beam crossing the frame with the mullion bars' shadows in the air.
// INTO: from the east wall, straight at the window, the bust in silhouette.
const CROSS = { pos: [0.9, 1.55, 3.1], target: [-1.0, 1.4, -1.0] };
const CROSS_IN = { pos: [0.1, 1.45, 2.2], target: [-1.1, 1.4, -1.0] };
const INTO = { pos: [2.3, 1.1, -1.1], target: [-2.5, 1.9, -0.7] };
const INTO_IN = { pos: [1.3, 1.15, -1.0], target: [-2.5, 1.95, -0.7] };
const ROOM_Q = { scene: 'the-room' };

const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const sine = (t) => 0.5 - 0.5 * Math.cos(Math.PI * t);

/** Straight dolly between two camera states, eased. */
const dolly = (from, to, { curve = sine, fov = [from.fov ?? 36, to.fov ?? from.fov ?? 36] } = {}) => (u) => {
  const t = curve(u);
  return { pos: lerp3(from.pos, to.pos, t), target: lerp3(from.target, to.target, t), fov: lerp(fov[0], fov[1], t) };
};

/** Arc around a centre at a fixed radius/height, angle in degrees (0 = +z). */
const arc = ({ center, radius, height, from, to, fov = 36, lift = 0, curve = sine, radiusTo = radius }) => (u) => {
  const t = curve(u);
  const a = (lerp(from, to, t) * Math.PI) / 180;
  const r = lerp(radius, radiusTo, t);
  return {
    pos: [center[0] + Math.sin(a) * r, height + lift * t, center[2] + Math.cos(a) * r],
    target: center,
    fov,
  };
};

// Base query for "shipping quality" plates: High preset at native render scale with full GTAO.
const HQ = { quality: 'high', scale: '1', 'g.ao': 'full-16-samples-temporal' };

// ---- in-page drivers (self-contained) ----

function setHourOnce(api, a) { api.daylight.setHour(a.hour); }

export const SHOTS = [
  // I. Hook — The Room. The sun moves, so the shaft swings through the dust and the patch crosses the floor.
  // The scene's god rays run at strength 0.5; the reel sets the same live uniform to 0.85. Bounce is
  // re-baked every few frames (the demo's scheduler re-bakes every 2 s while the hour moves, which pops).
  {
    id: 'shaft',
    seconds: 10,
    sides: { main: { ...HQ, ...ROOM_Q } },
    cam: dolly({ ...CROSS, fov: 36 }, { ...CROSS_IN, fov: 36 }, { curve: (t) => t }),
    setup: (api) => {
      api.tour.stop();
      api.daylight.setHour(15.5);
      if (api.bounce) api.bounce.force(15.5);
      if (api.post.godrays) api.post.godrays.strength.value = 0.85;
      const m = api.post.exposureMeter; if (m && m.enabled) m.notifyCut();
    },
    drive: (api, { u, f }) => {
      const h = 15.5 + (1 - Math.pow(1 - u, 1.6)) * 1.8; // moving from the first frame, settling at 17:18
      api.daylight.setHour(h, { refreshEnv: f % 6 === 0 });
      if (api.bounce && f >= 0 && f % 3 === 0) api.bounce.force(h);
    },
  },
  {
    id: 'sunset',
    seconds: 7,
    sides: { main: { ...HQ, ...ROOM_Q } },
    cam: dolly({ ...INTO, fov: 40 }, { ...INTO_IN, fov: 38 }, { curve: (t) => t }),
    setup: (api) => {
      api.tour.stop();
      api.daylight.setHour(16.65);
      if (api.bounce) api.bounce.force(16.65);
      if (api.post.godrays) api.post.godrays.strength.value = 0.85;
      const m = api.post.exposureMeter; if (m && m.enabled) m.notifyCut();
    },
    drive: (api, { u, f }) => {
      // Stops at 17:19: later the sun is level with the window head and the shaft breaks into wedges.
      const h = 16.65 + u * 0.67;
      api.daylight.setHour(h, { refreshEnv: f % 6 === 0 });
      if (api.bounce && f >= 0 && f % 3 === 0) api.bounce.force(h);
    },
  },
  {
    id: 'nightfall',
    seconds: 8,
    sides: { main: { ...HQ, ...ROOM_Q } },
    cam: dolly({ ...SHAFT, fov: 40 }, { ...push(SHAFT, 0.22), fov: 38 }, { curve: (t) => t }),
    setup: (api) => {
      api.tour.stop();
      api.daylight.setHour(18.1);
      if (api.bounce) api.bounce.force(18.1);
      if (api.post.godrays) api.post.godrays.strength.value = 0.85;
      const m = api.post.exposureMeter; if (m && m.enabled) m.notifyCut();
    },
    drive: (api, { u, f }) => {
      const k = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, u * 1.12));
      // Starts after sundown: the kit hands the key light from sun to moon in one frame when the sun
      // crosses the horizon (about 17:55 here), which reads as a pop inside a continuous shot.
      const h = 18.1 + k * 3.4;
      api.daylight.setHour(h, { refreshEnv: f % 6 === 0 });
      if (api.bounce && f >= 0 && f % 3 === 0) api.bounce.force(h);
    },
  },

  // II. Live lighting, on the other sets.
  {
    id: 'storm',
    seconds: 8,
    sides: { main: { ...HQ, scene: 'neon-alley', 'g.ssr': 'stochastic-ggx-denoise', 'g.reflect': 'full-resolution' } },
    cam: dolly(
      { pos: [-1.6, 0.75, 7.4], target: [0.4, 1.55, -4.5], fov: 34 },
      { pos: [-0.5, 1.05, 3.2], target: [0.3, 1.9, -8.0], fov: 38 },
    ),
    setup: (api) => {
      api.daylight.setHour(0.4);
      const d = api.scene.getObjectByName('alley-drone'); if (d) d.visible = false;
    },
    drive: (api, { f }) => { if (f === 18) api.storm.setEnabled(true); },
  },

  {
    id: 'timeofday',
    seconds: 8,
    sides: { main: { ...HQ, scene: 'fog-monolith' } },
    cam: arc({ center: [0.0, 2.6, -1.5], radius: 15.2, height: 2.4, from: 28, to: 46, fov: 34, lift: 0.5 }),
    drive: (api, { u }) => {
      const t = u < 0.5 ? 0 : 1; void t;
      const k = 0.5 - 0.5 * Math.cos(Math.PI * u);
      api.daylight.setHour((16.6 + k * (24.6 - 16.6)) % 24, { refreshEnv: api.__f % 6 === 0 });
      api.__f = (api.__f || 0) + 1;
    },
  },
  {
    id: 'weather',
    seconds: 6,
    sides: { main: { ...HQ, scene: 'field-glb' } },
    cam: dolly(
      { pos: [10.0, 1.5, 10.5], target: [-1.0, 2.2, -2.0], fov: 34 },
      { pos: [8.2, 1.45, 9.4], target: [-1.0, 2.3, -2.0], fov: 34 },
    ),
    setup: (api) => { api.daylight.setHour(17.7); },
    drive: (api, { u, f }) => {
      const k = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, u * 1.15));
      const A = { cover: 0.0, cloudy: 0.0, murk: 0.6, blue: 0.3 };
      const B = { cover: 0.62, cloudy: 1.0, murk: 1.0, blue: 0.0 };
      for (const key of Object.keys(A)) api.sky.uniforms[key].value = A[key] + (B[key] - A[key]) * k;
      api.ctx.wind.strength.value = 0.25 + k * 1.75;
      if (f % 8 === 0) api.sky.environment(true);
    },
  },
  {
    id: 'looks',
    seconds: 8,
    sides: { main: { ...HQ, scene: 'gallery' } },
    cam: dolly(
      { pos: [-4.2, 2.2, 5.4], target: [-0.6, 1.45, -2.4], fov: 40 },
      { pos: [-3.2, 2.1, 4.0], target: [-0.4, 1.45, -2.4], fov: 40 },
    ),
    looks: ['golden-hour', 'noir-chiaroscuro', 'anime-cel-bright', 'bioluminescent-twilight'],
    // drive is generated by capture.mjs from `looks` (blended presets are computed in Node).
  },

  // III. The graphics menu — wipes, ordered by measured strength (tools/reel/find.mjs).
  {
    id: 'godrays',
    seconds: 5.5,
    sides: {
      A: { ...HQ, ...ROOM_Q, 'g.godrays': 'off', 'g.volumetricFog': 'off', 'g.dust': 'off' },
      B: { ...HQ, ...ROOM_Q },
    },
    cam: dolly({ ...CROSS_IN, fov: 36 }, { ...CROSS, fov: 36 }),
    setup: (api) => {
      api.tour.stop();
      api.daylight.setHour(16.45);
      if (api.bounce) api.bounce.force(16.45);
      if (api.post.godrays) api.post.godrays.strength.value = 0.85;
      const m = api.post.exposureMeter; if (m && m.enabled) m.notifyCut();
    },
  },
  {
    id: 'pathtrace',
    seconds: 5,
    still: true,
    accumulate: { A: 90, B: 900 },
    sides: {
      A: { ...HQ, scene: 'gallery' },
      B: { ...HQ, scene: 'gallery', pt: '1' },
    },
    cam: () => ({ pos: [-3.6, 2.15, 4.6], target: [-0.6, 1.45, -2.4], fov: 40 }),
    setup: (api) => { api.daylight.setHour(16.9); if (api.traced) api.traced.setWipe(0); },
  },
  {
    id: 'bloom',
    seconds: 4.5,
    sides: {
      A: { ...HQ, scene: 'fog-monolith', 'g.bloom': 'off', 'g.lensflare': 'off' },
      B: { ...HQ, scene: 'fog-monolith', 'g.bloom': 'on', 'g.lensflare': 'on' },
    },
    cam: arc({ center: [0.0, 2.6, -1.5], radius: 11.5, height: 2.0, from: 14, to: 24, fov: 32 }),
    setup: (api) => { api.daylight.setHour(0.5); },
  },
  {
    id: 'reflections',
    seconds: 5,
    sides: {
      A: { ...HQ, scene: 'neon-alley', 'g.ssr': 'off', 'g.reflect': 'off' },
      B: { ...HQ, scene: 'neon-alley', 'g.ssr': 'stochastic-ggx-denoise', 'g.reflect': 'full-resolution' },
    },
    cam: dolly(
      { pos: [-1.5, 0.52, 6.6], target: [0.4, 1.0, -6.0], fov: 34 },
      { pos: [-0.9, 0.6, 5.0], target: [0.4, 1.1, -6.0], fov: 34 },
    ),
    setup: (api) => {
      api.daylight.setHour(0.4);
      const d = api.scene.getObjectByName('alley-drone'); if (d) d.visible = false;
    },
  },
  {
    id: 'stack',
    seconds: 5.5,
    sides: {
      A: { ...HQ, ...ROOM_Q, 'g.ssgi': 'off', 'g.ao': 'off', 'g.contact': 'off', 'g.shadowMap': '1024', 'g.skySpecular': 'off' },
      B: { ...HQ, ...ROOM_Q, 'g.ssgi': 'full-resolution', 'g.ao': 'full-16-samples-temporal', 'g.contact': 'full-resolution', 'g.shadowMap': '4096', 'g.skySpecular': 'on' },
    },
    // Close on the desk: contact shadows and occlusion under the brass, bounce in the creases.
    cam: dolly({ pos: [1.95, 1.42, -1.0], target: [0.6, 0.85, -2.9], fov: 32 }, { ...DESK, fov: 32 }),
    setup: (api) => {
      api.tour.stop();
      api.daylight.setHour(16.5);
      if (api.bounce) api.bounce.force(16.5);
      const m = api.post.exposureMeter; if (m && m.enabled) m.notifyCut();
    },
  },
  {
    id: 'dof',
    seconds: 4.5,
    sides: {
      A: { ...HQ, scene: 'neon-alley', 'g.dof': 'off' },
      B: { ...HQ, scene: 'neon-alley', 'g.dof': 'on' },
    },
    cam: dolly(
      { pos: [-2.0, 1.15, 6.6], target: [-0.4, 1.4, -8.0], fov: 32 },
      { pos: [-1.8, 1.12, 6.0], target: [-0.4, 1.45, -8.0], fov: 32 },
    ),
    setup: (api) => {
      api.daylight.setHour(0.4);
      const d = api.scene.getObjectByName('alley-drone'); if (d) d.visible = false;
      if (api.post.dof) { api.post.dof.focusDistance.value = 3.4; api.post.dof.focalLength.value = 1.6; api.post.dof.bokehScale.value = 3; }
    },
  },
  {
    id: 'aa',
    seconds: 4,
    punchIn: 2,
    sides: {
      A: { ...HQ, scene: 'neon-alley', 'g.aa': 'none' },
      B: { ...HQ, scene: 'neon-alley', 'g.aa': 'temporal-upscale-taau' },
    },
    cam: dolly(
      { pos: [0.4, 1.8, 11.0], target: [0.0, 2.3, -8.0], fov: 34 },
      { pos: [0.25, 1.82, 10.2], target: [0.0, 2.3, -8.0], fov: 34 },
    ),
    setup: (api) => {
      api.daylight.setHour(0.4);
      const d = api.scene.getObjectByName('alley-drone'); if (d) d.visible = false;
    },
  },
  {
    id: 'film',
    seconds: 4.5,
    sides: {
      A: { ...HQ, scene: 'neon-alley', 'g.motionBlur': 'off', 'g.grain': 'off', 'g.chromaticAberration': 'off' },
      B: { ...HQ, scene: 'neon-alley', 'g.motionBlur': 'on', 'g.grain': 'on', 'g.chromaticAberration': 'subtle' },
    },
    cam: arc({ center: [0.2, 1.6, -3.0], radius: 6.5, height: 1.4, from: -38, to: 30, fov: 36, curve: (t) => t }),
    setup: (api) => {
      api.daylight.setHour(0.4);
      const d = api.scene.getObjectByName('alley-drone'); if (d) d.visible = false;
    },
  },
  {
    id: 'ticker',
    seconds: 7,
    sides: { main: { ...HQ, scene: 'field-glb' } },
    cam: arc({ center: [-1.0, 1.0, -1.0], radius: 7.1, height: 1.6, from: 30, to: 54, fov: 38 }),
    setup: (api) => { api.daylight.setHour(17.0); },
  },

  // IV. Built to ship.
  {
    id: 'tiers',
    seconds: 5,
    sides: {
      low: { scene: 'neon-alley', quality: 'low' },
      medium: { scene: 'neon-alley', quality: 'medium' },
      high: { scene: 'neon-alley', quality: 'high' },
      ultra: { scene: 'neon-alley', quality: 'ultra' },
    },
    cam: dolly(
      { pos: [-1.2, 1.05, 6.8], target: [0.5, 1.7, -6.0], fov: 38 },
      { pos: [-0.9, 1.1, 5.6], target: [0.4, 1.8, -6.0], fov: 38 },
    ),
    setup: (api) => {
      api.daylight.setHour(0.4);
      const d = api.scene.getObjectByName('alley-drone'); if (d) d.visible = false;
    },
  },
  {
    id: 'dropin',
    seconds: 6,
    path: '/dropin.html',
    ready: '__dropin',
    sides: { A: { off: '1' }, B: {} },
    cam: dolly(
      { pos: [6.2, 1.7, 7.4], target: [-0.6, 1.4, -0.6], fov: 40 },
      { pos: [4.6, 1.5, 6.6], target: [-0.6, 1.4, -0.6], fov: 40 },
    ),
    setup: (api, a) => {
      api.rig.daylight.setHour(17.6);
      if (a.side === 'A') api.rig.setEnabled(false);
    },
  },
  {
    id: 'diagnostics',
    seconds: 4.5,
    sides: { main: { ...HQ, scene: 'gallery' } },
    cam: dolly(
      { pos: [0.6, 3.2, 10.6], target: [0.0, 1.6, -1.5], fov: 36 },
      { pos: [0.4, 3.0, 9.4], target: [0.0, 1.6, -1.5], fov: 36 },
    ),
    setup: (api) => { api.daylight.setHour(14.5); },
    drive: (api, { u }) => {
      const want = u < 0.34 ? 'none' : u < 0.67 ? 'false-color' : 'normals';
      if (api.__diag === want) return;
      api.__diag = want;
      if (want === 'none') { api.post.setOverlay('none'); api.setDebugView('lit'); }
      if (want === 'false-color') { api.setDebugView('lit'); api.post.setOverlay('false-color'); }
      if (want === 'normals') { api.post.setOverlay('none'); api.setDebugView('normals'); }
    },
  },
  {
    id: 'endplate',
    seconds: 9,
    sides: { main: { ...HQ, ...ROOM_Q } },
    cam: dolly({ ...INTO_IN, fov: 38 }, { pos: [0.9, 1.18, -0.95], target: [-2.5, 1.95, -0.7], fov: 38 }, { curve: (t) => t }),
    setup: (api) => {
      api.tour.stop();
      api.daylight.setHour(17.3);
      if (api.bounce) api.bounce.force(17.3);
      if (api.post.godrays) api.post.godrays.strength.value = 0.85;
      const m = api.post.exposureMeter; if (m && m.enabled) m.notifyCut();
    },
    prewarm: 240,
  },
];

export { setHourOnce, ease as easeInOut, easeOut };
