// The Room's fixed numbers: shell, openings, prop placement, cameras, day-key overrides and the sky cut.
// Imports nothing, so render tests can read the camera table without loading three.js.
//
// Units are metres. The interior spans x -2.5..2.5 (west..east), z -3.5..3.5 (north..south), y 0..3.4.
// The window is in the west wall, the door in the south wall. At 16:30 the kit's sun stands at about
// (-0.92, 0.31, 0.23), so light enters travelling +x and slightly -z, lands on the floor from about
// x 0.2 eastwards and climbs the east wall.

/** Interior environment intensity on every interior surface: image-based sky light has no occlusion. */
export const SKY_CUT = 0.22;

export const ROOM = {
  interior: { x: [-2.5, 2.5], z: [-3.5, 3.5], height: 3.4 },
  wall: 0.4,
  /** West wall opening: z range, sill and head heights, panes across x high, bar section. */
  window: { z: [-1.25, 0.05], sill: 0.9, head: 3.0, panes: [3, 4], bar: 0.06 },
  /** South wall opening: centre x, width, height; the leaf is hinged on its east edge. */
  door: { x: 1.2, width: 1.0, height: 2.1, open: 35 },
  lane: {
    ground: 60,
    facing: { z: 9.5, depth: 2.5, height: 6, x: [-30, 30] },
    gardenWall: { x: -9, thickness: 0.3, height: 1.5, z: [-30, 9.5] },
  },
  props: {
    desk: { at: [0.9, 0, -2.85], rotY: 0 },
    deskLamp: { at: [1.6, 0, -3.15], rotY: -0.5 },
    oilLamp: { at: [0.25, 0, -3.1], rotY: 0 },
    vase: { at: [0.4, 0, -2.55], rotY: 0 },
    goblets: { at: [0.92, 0, -2.55], rotY: 0.4 },
    deskBooks: { at: [0.95, 0, -3.2], rotY: 0.1 },
    bustStand: { at: [-1.2, 0, -0.9], size: [0.34, 1.05, 0.34] },
    bust: { rotY: Math.PI * 0.5 },
    armchair: { at: [-1.55, 0, 2.5], rotY: Math.PI * 0.8 },
    bookshelf: { at: [-0.9, 0, -3.2], rotY: 0 },
    shelfBooks: [
      { at: [-1.45, 0.9, -3.22], rotY: 0 },
      { at: [-0.85, 1.32, -3.22], rotY: 0 },
      { at: [-1.4, 1.74, -3.22], rotY: 0 },
    ],
    clock: { at: [1.2, 2.35, -3.49], rotY: 0 },
    picture: { at: [2.49, 1.75, 1.3], rotY: -Math.PI * 0.5 },
  },
  /** Desk-lamp IES spot: where the shade sits and where it points (desk top). */
  deskLight: { at: [1.48, 1.32, -2.87], target: [1.3, 0.79, -2.7] },
  /** Oil-lamp flame. */
  oilFlame: { at: [0.25, 1.12, -3.1] },
};

export const ROOM_CAMERAS = {
  threshold: { label: 'Threshold', pos: [1.6, 1.6, 8.5], target: [0.4, 1.3, 0] },
  shaft: { label: 'Window Shaft', pos: [2.2, 1.9, 1.9], target: [-0.9, 0.6, -1.6] },
  desk: { label: 'Desk', pos: [1.7, 1.3, -1.5], target: [0.7, 0.85, -2.9] },
  bounce: { label: 'Bounce', pos: [-2.0, 1.6, -0.4], target: [1.6, 1.5, 2.6] },
  lamplight: { label: 'Lamplight', pos: [2.2, 1.9, 1.9], target: [-0.9, 0.6, -1.6], hour: 21.5 },
};

const DAY_SKY = { sky: ['#6f9bdc', '#c8dcf4', '#8c8478'] };
const COOL_MOON = { moon: ['#9fb6e8', 0.9] };

/** Partial day keys, applied over the kit's `DAY.keys` entry with the same `hour`. */
export const ROOM_KEY_OVERRIDES = {
  0: COOL_MOON,
  4.8: COOL_MOON,
  8.0: DAY_SKY,
  12.0: DAY_SKY,
  14.3: DAY_SKY,
  16.6: { sky: ['#7e94c4', '#f0cfa8', '#8a7460'] },
  19.6: COOL_MOON,
  24: COOL_MOON,
};
