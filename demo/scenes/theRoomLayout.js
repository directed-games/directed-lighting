// The Room's fixed numbers: shell, openings, prop placement, cameras, day-key overrides and the sky cut.
// Imports nothing, so render tests can read the camera table without loading three.js.
//
// Units are metres. The interior spans x -2.5..2.5 (west..east), z -3.5..3.5 (north..south), y 0..3.4.
// The window is in the west wall, the door in the south wall. At 16:30 the kit's sun stands at about
// (-0.92, 0.31, 0.23), so light enters travelling +x and slightly -z, lands on the floor from about
// x 0.2 eastwards to just short of the desk, and climbs the east wall.

/** Interior environment intensity on every interior surface: image-based sky light has no occlusion. */
export const SKY_CUT = 0.12;

export const ROOM = {
  interior: { x: [-2.5, 2.5], z: [-3.5, 3.5], height: 3.4 },
  wall: 0.4,
  /** West wall opening: z range, sill and head heights, panes across x high, bar section. */
  window: { z: [-1.25, 0.05], sill: 0.9, head: 3.0, panes: [3, 4], bar: 0.06 },
  /** South wall opening: centre x, width, height; the leaf is hinged on its east edge. */
  door: { x: 1.2, width: 1.0, height: 2.1, open: 70 },
  lane: {
    ground: 60,
    facing: { z: 9.5, depth: 2.5, height: 6, x: [-30, 30] },
    gardenWall: { x: -9, thickness: 0.3, height: 1.5, z: [-30, 9.5] },
    // The rest of the row, so the room is a house in a street and not a box on a plain: a taller
    // neighbour across a narrow alley to the east, and a block across the back. Nothing stands west of
    // the garden wall, where the low sun comes from.
    neighbour: { x: [5.6, 16], z: -7, height: 6.8 },
    backdrop: { x: [-9, 16], z: [-15, -8], height: 9 },
  },
  props: {
    // The desk (2 m by 0.95 m) stands against the north wall, its front at z -2.37: the afternoon patch
    // stops just short of it. (Pulled forward so the patch climbs it, the patch and the desk lamp light
    // the same stretch of ceiling and the bounce-follows-the-hour check cannot tell the bakes apart.)
    desk: { at: [0.9, 0, -2.85], rotY: 0 },
    // Turned so the arm reaches forward over the desk and the shade opens onto its right half.
    deskLamp: { at: [1.6, 0, -3.15], rotY: 2.29 },
    oilLamp: { at: [0.25, 0, -3.1], rotY: 0 },
    vase: { at: [0.4, 0, -2.55], rotY: 0 },
    goblets: { at: [0.1, 0, -2.62], rotY: 0.4 },
    deskBooks: { at: [0.95, 0, -3.2], rotY: 0.1 },
    // Polished brass pan (scaled to 35 cm across) on its rim against the wall; `facing` is the normal of
    // its inside, the half-way vector between the `desk` camera and the crossing of the window's middle
    // bars (y 1.95, z -0.38; the bust stands in front of the lower panes as seen from the desk), so the
    // pan shows a cross of bars against the sky.
    pan: { at: [0.75, 0, -3.2], lift: 0.18, scale: 1.8, facing: [-0.18, 0.27, 0.95] },
    bustStand: { at: [-1.2, 0, -0.9], size: [0.34, 1.05, 0.34] },
    // Facing south, a little toward the window: from `shaft` the face is in three-quarter view, the window
    // light rakes across the window-side cheek and the terminator runs down the face.
    bust: { rotY: -0.2 },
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
  /**
   * Desk-lamp IES spot, in the lamp model's own space (desk_lamp_arm_01, base at the origin): the bulb's
   * centre inside the shade, and the shade's axis (down and forward out of its opening, from the shade's
   * vertices). The light sits a little in front of the bulb along the axis and is carried by the lamp's
   * pose, so the pool lands where the shade points.
   */
  deskLight: { bulb: [-0.002, 0.691, -0.175], aim: [0, -0.9, -0.44], inset: 0.03 },
  /** Oil-lamp flame: the wick inside the glass chimney (the model's flame card is 0.47..0.53 m up). */
  oilFlame: { at: [0.25, 1.3, -3.1] },
};

export const ROOM_CAMERAS = {
  // Close on the open door: a large dark doorway framed by the facade and the cobbles, the room, the
  // beam and a strip of the sun patch inside, the sunlit alley at the right.
  threshold: { label: 'Threshold', pos: [2.0, 1.3, 6.5], target: [0.55, 0.95, -1.5] },
  // West of centre, so the camera sees the bust about 100 degrees from the window light: one side lit,
  // the other in the room's cool shadow, the terminator between.
  shaft: { label: 'Window Shaft', pos: [0.9, 1.85, 2.3], target: [-0.6, 0.7, -1.7] },
  desk: { label: 'Desk', pos: [1.7, 1.3, -1.5], target: [0.7, 0.85, -2.9] },
  bounce: { label: 'Bounce', pos: [-2.0, 1.5, -0.4], target: [1.9, 1.95, 1.9] },
  lamplight: { label: 'Lamplight', pos: [0.9, 1.85, 2.3], target: [-0.6, 0.7, -1.7], hour: 21.5 },
};

// A cool sky and a cool, pale haze by day, so the warm sun reads against them (the stock keys are peach
// at every daytime hour, and the haze tints the fog and the dust).
const DAY_SKY = { sky: ['#6f9bdc', '#c8dcf4', '#8c8478'], haze: '#b9c6d8' };
// A cool moon, dimmer than the stock one: at 0.9 its patch on the floor read as late sunlight.
const COOL_MOON = { moon: ['#8eaaf0', 0.45], sky: ['#070b16', '#18243a', '#0c0f16'], haze: '#1a2234' };

/** Partial day keys, applied over the kit's `DAY.keys` entry with the same `hour`. */
export const ROOM_KEY_OVERRIDES = {
  0: COOL_MOON,
  4.8: COOL_MOON,
  8.0: DAY_SKY,
  12.0: DAY_SKY,
  14.3: DAY_SKY,
  // Low and warm, but a golden white rather than the stock orange, which tinted the whole interior.
  16.6: { sky: ['#5f86cf', '#b4c8e4', '#7a766f'], sun: ['#ffcc98', 4.4], haze: '#c0c8d4', glow: 0.5 },
  // Sunset turns the patch orange against a sky going blue-violet. The stock key (red sun, red haze and
  // the warm dusk grade) took the whole interior to one red.
  17.7: { sky: ['#5c6898', '#f0a878', '#4c4040'], sun: ['#ffa060', 1.8], haze: '#8e8c9c', grade: 'day' },
  19.6: COOL_MOON,
  24: COOL_MOON,
};
