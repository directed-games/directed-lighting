// Scene 1 (DEFAULT): The Room — a ground-floor study with one tall mullioned window and a door ajar onto
// a sunlit lane. The lighting does the work: the afternoon sun through the window is the key, bounce is
// the only fill, sky light is cut on the room's surfaces so it does not flatten the interior, and two
// practicals (an IES desk lamp and a flickering oil lamp) take over at night.
//
// The shell (walls, window, door, lane) is built here so the openings sit where the sun needs them;
// surfaces and props are Poly Haven CC0 assets fetched by `npm run assets`. Without an asset loader
// (unit tests in Node) the shell is built with flat colours, no props, and `ready` is already resolved.
import * as THREE from 'three/webgpu';
import { lights, positionWorld, normalWorld, texture, normalMap, select, vec3, vec4, uniform, mix, luminance, cameraViewMatrix, modelNormalMatrix } from 'three/tsl';
import {
  DAY,
  SUN_SHADOW,
  createLampPools,
  createLampPoolController,
  createIESSpotLight,
  makeProceduralIESTexture,
  createLightingVolumes,
  createVolumetricFogVolume,
  createSubsurfaceMaterial,
  createGlassMaterial,
  prepareGLTF,
  createProbeGrid,
  createReflectionProbe,
} from '../../src/index.js';
import { ROOM, ROOM_CAMERAS, ROOM_KEY_OVERRIDES, SKY_CUT } from './theRoomLayout.js';

const keys = DAY.keys.map((k) => ({ ...k, ...(ROOM_KEY_OVERRIDES[k.hour] || {}) }));

export const THE_ROOM_META = {
  id: 'the-room',
  name: 'The Room',
  tagline: 'Sun through a mullioned window · bounce-only fill · IES desk lamp · door to a sunlit lane · Assets: Poly Haven (CC0)',
  defaultHour: 16.5,
  defaultWeather: 'blue',
  // One shadow map, so the dust shaft is shadow-map raymarched on every preset (screen-space shafts need
  // the sun in frame, which no interior camera has). GodraysNode's density is per 100 world units and
  // its distance attenuation is keyed to the shadow camera's far plane (about 200 m out here): at the
  // menu row's stock values a 5 m room shows no shaft at all. The cap is kept well above the typical
  // weight, so the haze grows with the length of lit air a view ray crosses (bright along the beam, faint
  // where a ray only clips it); a low cap with a high density saturated every lit ray to the same veil.
  quality: {
    cascades: 1,
    shadowReach: 14,
    godrays: { mode: 'shadow', strength: 0.5, steps: 32, density: 6, maxDensity: 0.3, distanceAttenuation: 0 },
  },
  sky: {
    // A brighter sky without the stock warm tint: the sky through the window is the room's cool fill
    // (through the probe bake and on the reveal), and at the stock level the warm floor bounce buried it.
    atmosphere: { moons: [{ azimuth: 250, elevation: 26, size: 2.6, colour: '#dfe8ff' }], skyGain: 1.5, skyTint: [0.96, 0.98, 1.04] },
    // The stock bias (-0.0006 of a 420 m depth range, about 25 cm) and normal bias are sized for
    // exteriors; at room scale they let the sun through the joints of 40 cm walls. A narrower filter
    // keeps the 6 cm mullion bars' shadows.
    shadowConfig: { ...SUN_SHADOW, bias: -0.00004, normalBias: 0.015, radius: 1 },
  },
  daylight: { config: { keys } },
  tourSweep: false,
  // A low key (the meter's default middle grey is 0.22) keeps the room an interior: metered to middle
  // grey, the shadowed walls and the bounce frame came up flat.
  exposureMeter: { minGain: 0.35, maxGain: 3.0, targetLuma: 0.12 },
  volumeEffects: true,
  cameras: ROOM_CAMERAS,
};

/** Flat colours for the shell when no assets are loaded (Node unit tests). */
const FLAT = {
  plaster: { colour: '#d6cfc2', roughness: 0.9 },
  wood: { colour: '#8a6a50', roughness: 0.85 },
  joinery: { colour: '#3e2c20', roughness: 0.6 },
  cobble: { colour: '#7a746c', roughness: 0.85 },
  brick: { colour: '#8a4c3c', roughness: 0.85 },
};

/** Texture set and world-space tile size (metres per texture repeat) for each shell surface. */
const SURFACES = {
  plaster: { id: 'painted_plaster_wall', tile: 2.0 },
  // The worn floorboards (an orange-red pine as shipped, mean sRGB 138/88/48) are desaturated, lifted and
  // tinted toward a pale, weathered oak (about 145/124/110), and
  // kept mostly matte (roughness 0.6..1), so the window patch and its mullion shadows read against the
  // shade and the bounce off the floor is warm, not orange: at full saturation it tinted the whole room.
  // A glossy finish at the hero camera's grazing view washed the bar shadows out.
  wood: { id: 'wood_floor_worn', tile: 2.2, roughness: [0.6, 1], albedo: 1.8, saturation: 0.25, tint: [1.0, 0.95, 0.85], turn: true },
  // Window bars and the door leaf: the same boards, dark-stained and with a satin finish.
  joinery: { id: 'wood_floor_worn', tile: 1.2, roughness: [0.45, 0.75], albedo: 0.5, saturation: 0.75 },
  // The cobbles' packed AO channel is close to black across the whole texture (mean 1/255): read as AO it
  // removed all sky light from the lane, which went black wherever the sun did not reach.
  cobble: { id: 'cobblestone_01', tile: 2.5, ao: false },
  brick: { id: 'red_brick_03', tile: 2.0 },
};

/**
 * Planar world-space UVs picked by the dominant world normal axis (boxes and planes only). `turn` swaps
 * the horizontal axes on up-facing surfaces, so floorboards run north-south, away from the window.
 */
function worldUV(tile, turn = false) {
  const a = normalWorld.abs();
  const p = positionWorld;
  return select(a.x.greaterThan(a.y.max(a.z)), p.zy, select(a.y.greaterThan(a.z), turn ? p.zx : p.xz, p.xy)).div(tile);
}

const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
/** Height of the desk top, where the desk props stand. */
const DESK_TOP = 0.79;
/** Interior surfaces of the window reveal see the sky directly: they keep most of its light (cool by day). */
const REVEAL_SKY = 0.8;

/**
 * Where the desk lamp's light sits and points in the room: the lamp model's bulb and shade axis carried
 * by its pose, so the IES pool lands where the shade points.
 */
export function deskLampLight({ at, rotY }, { bulb, aim, inset }) {
  const turn = new THREE.Quaternion().setFromAxisAngle(UP, rotY);
  const base = new THREE.Vector3(at[0], DESK_TOP, at[2]);
  const axis = new THREE.Vector3(...aim).normalize().applyQuaternion(turn);
  const position = new THREE.Vector3(...bulb).applyQuaternion(turn).add(base).addScaledVector(axis, inset);
  return { position, axis, target: position.clone().add(axis) };
}

export function buildTheRoomScene({ scene, volumetricScene, sky, env, quality, ctx, extraLights = [], assets }) {
  const { interior: I, wall: T, window: W, door: D, lane: L, props: P } = ROOM;
  const [X0, X1] = I.x;
  const [Z0, Z1] = I.z;
  const H = I.height;

  // --- Practicals -------------------------------------------------------------------------------
  const lampAt = deskLampLight(P.deskLamp, ROOM.deskLight);
  const LAMP_INTENSITY = 7;
  let lampOn = true;
  const deskLamp = createIESSpotLight(scene, {
    colour: '#ffc58a',
    intensity: LAMP_INTENSITY,
    distance: 7,
    // A 40° half-angle: the shade's opening. Wider, the cone spilled past the desk onto the floor in front
    // of it, and its bounce lit the ceiling over the afternoon patch.
    angle: 0.7,
    penumbra: 0.6,
    position: lampAt.position.toArray(),
    target: lampAt.target.toArray(),
    iesMap: makeProceduralIESTexture('downlight'),
    castShadow: true,
    shadowMapSize: 1024,
  });
  deskLamp.light.shadow.camera.near = 0.05;

  const pools = createLampPools(scene, { dynamic: 1, baked: 0 });
  const flame = { at: new THREE.Vector3(...ROOM.oilFlame.at), colour: new THREE.Color('#ffa24e'), strength: 0, reach: 2.2 };
  // The oil lamp is lit for the evening: out by day, rising as the sun goes down (see update).
  let flameMesh = null;
  const lamps = createLampPoolController({ pools, sources: { dynamic: [flame] }, context: ctx });

  // --- Bounce ---------------------------------------------------------------------------------------
  // The only fill. The host bakes the grid and re-bakes it when the hour moves (demo/host/bounce.js), so
  // it holds the current hour's light and carries its own white tint: it is not passed to
  // createDaylight, whose hourly tint is meant for a grid baked once.
  const probeGrid = createProbeGrid({ size: [4.6, 3.0, 6.6], resolution: [6, 4, 8], center: [0, 1.7, 0], context: ctx });
  probeGrid.userData.probeTint = uniform(new THREE.Color(1, 1, 1));
  scene.add(probeGrid);
  // Brass and the oil lamp reflect the room through a local probe captured after each bake.
  // The host binds the capture as each prop's plain envMap (no box projection), so it is taken where the
  // props stand, above the desk by the brass pan. From the middle of the room the window lay in another
  // direction, and the brass showed plaster where the window should be. `far` reaches past the sky dome
  // (5 km): at 60 m the capture left the sky out, so the window held black.
  const reflectionProbe = createReflectionProbe({
    id: 'room', position: [0.75, 0.97, -3.02], boxMin: [-2.5, 0, -3.5], boxMax: [2.5, 3.4, 3.5], size: 256, near: 0.1, far: 6000, pmrem: true,
  });
  const reflective = [];

  const roomLights = lights([sky.sun, deskLamp.light, ...pools.dynamic, ...extraLights, probeGrid]);
  const lightSets = { still: roomLights, dynamic: roomLights, far: roomLights };

  // --- Surfaces ---------------------------------------------------------------------------------
  // Interior materials carry the sky cut; `api.setSkyCut` switches all of them.
  const interiorMaterials = new Set();
  const surface = (name, kind, interior) => {
    const flat = FLAT[kind];
    const m = new THREE.MeshStandardNodeMaterial({ name: `room-${name}`, color: flat.colour, roughness: flat.roughness, metalness: 0 });
    m.envMap = env;
    m.envMapIntensity = interior ? SKY_CUT : 1;
    m.lightsNode = roomLights;
    m.userData.trace = { color: new THREE.Color(flat.colour), roughness: flat.roughness };
    m.userData.surface = kind;
    if (interior) interiorMaterials.add(m);
    return m;
  };
  const mats = {
    plaster: surface('plaster', 'plaster', true),
    ceiling: surface('ceiling', 'plaster', true),
    facade: surface('facade', 'plaster', false),
    wood: surface('wood', 'wood', true),
    joinery: surface('joinery', 'joinery', true),
    reveal: surface('reveal', 'plaster', false),
    cobble: surface('cobble', 'cobble', false),
    brick: surface('brick', 'brick', false),
  };

  // The ceiling casts from its top face. Cast from the underside (the default for merged proxies), the
  // sun leaks along every wall-to-ceiling joint, where receivers sit within the bias of that face.
  mats.ceiling.shadowSide = THREE.FrontSide;
  mats.reveal.envMapIntensity = REVEAL_SKY;

  // --- Shell ------------------------------------------------------------------------------------
  const stillMeshes = [];
  const depthMeshes = [];
  /** Axis-aligned box from min to max corner; casts and receives shadows, merged as still geometry. */
  const box = (min, max, material, parent = scene) => {
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const m = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    m.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    stillMeshes.push(m);
    depthMeshes.push(m);
    return m;
  };

  const [WZ0, WZ1] = W.z;
  const DX0 = D.x - D.width / 2, DX1 = D.x + D.width / 2;
  const skin = 0.02;
  const XO = X0 - T, XE = X1 + T, ZN = Z0 - T, ZS = Z1 + T;
  const top = H + T;

  // West wall around the window opening (the reveal is the full wall depth).
  box([XO, 0, ZN], [X0, H, WZ0], mats.plaster);
  box([XO, 0, WZ1], [X0, H, ZS], mats.plaster);
  box([XO, 0, WZ0], [X0, W.sill, WZ1], mats.plaster);
  box([XO, W.head, WZ0], [X0, H, WZ1], mats.plaster);
  // East and north walls; south wall around the door.
  box([X1, 0, ZN], [XE, H, ZS], mats.plaster);
  box([X0, 0, ZN], [X1, H, Z0], mats.plaster);
  box([X0, 0, Z1], [DX0, H, ZS], mats.plaster);
  box([DX1, 0, Z1], [X1, H, ZS], mats.plaster);
  box([DX0, D.height, Z1], [DX1, H, ZS], mats.plaster);
  // Ceiling slab over everything, and the floorboards one centimetre above the lane cobbles.
  box([XO, H, ZN], [XE, top, ZS], mats.ceiling);
  box([X0, -0.1, Z0], [X1, 0.01, Z1], mats.wood);

  // Rendered facade: a thin outer skin with full sky light, so the outside of the building is not cut.
  box([XO - skin, 0, ZN - skin], [XO, top, WZ0], mats.facade);
  box([XO - skin, 0, WZ1], [XO, top, ZS + skin], mats.facade);
  box([XO - skin, 0, WZ0], [XO, W.sill, WZ1], mats.facade);
  box([XO - skin, W.head, WZ0], [XO, top, WZ1], mats.facade);
  box([XE, 0, ZN - skin], [XE + skin, top, ZS + skin], mats.facade);
  box([XO, 0, ZN - skin], [XE, top, ZN], mats.facade);
  box([XO, 0, ZS], [DX0, top, ZS + skin], mats.facade);
  box([DX1, 0, ZS], [XE, top, ZS + skin], mats.facade);
  box([DX0, D.height, ZS], [DX1, top, ZS + skin], mats.facade);

  // Window reveal: a thin skin on its four faces. They look straight at the sky, so they keep its light
  // (the cool side of the day's warm-against-cool), where the sky cut would leave them dead grey.
  box([XO, W.sill, WZ0], [X0, W.head, WZ0 + skin], mats.reveal);
  box([XO, W.sill, WZ1 - skin], [X0, W.head, WZ1], mats.reveal);
  box([XO, W.sill, WZ0], [X0, W.sill + skin, WZ1], mats.reveal);
  box([XO, W.head - skin, WZ0], [X0, W.head, WZ1], mats.reveal);

  // Window bars: 3 panes across by 4 high, in the middle of the reveal. No glazing.
  const [across, high] = W.panes;
  const barX = X0 - T / 2, b = W.bar / 2;
  for (let k = 1; k < across; k++) {
    const z = WZ0 + ((WZ1 - WZ0) * k) / across;
    box([barX - b, W.sill, z - b], [barX + b, W.head, z + b], mats.joinery);
  }
  for (let k = 1; k < high; k++) {
    const y = W.sill + ((W.head - W.sill) * k) / high;
    box([barX - b, y - b, WZ0], [barX + b, y + b, WZ1], mats.joinery);
  }

  // Door leaf hinged on its east edge, standing open inwards.
  const hinge = new THREE.Group();
  hinge.position.set(DX1, 0, Z1);
  hinge.rotation.y = -D.open * DEG;
  scene.add(hinge);
  box([-D.width + 0.01, 0.01, -0.05], [0, D.height - 0.02, 0], mats.joinery, hinge);

  // --- Lane -------------------------------------------------------------------------------------
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(L.ground, L.ground).rotateX(-Math.PI / 2), mats.cobble);
  ground.receiveShadow = true;
  scene.add(ground);
  depthMeshes.push(ground);
  const F = L.facing;
  box([F.x[0], 0, F.z], [F.x[1], F.height, F.z + F.depth], mats.brick);
  const G = L.gardenWall;
  box([G.x - G.thickness, 0, G.z[0]], [G.x, G.height, G.z[1]], mats.brick);
  const N = L.neighbour, B = L.backdrop;
  box([N.x[0], 0, N.z], [N.x[1], N.height, ZS], mats.brick);
  box([B.x[0], 0, B.z[0]], [B.x[1], B.height, B.z[1]], mats.facade);

  // Bust stand: a plain plaster plinth in the window light.
  const S = P.bustStand;
  box([S.at[0] - S.size[0] / 2, 0, S.at[2] - S.size[2] / 2], [S.at[0] + S.size[0] / 2, S.size[1], S.at[2] + S.size[2] / 2], mats.plaster);

  // --- Dust and lighting volume -----------------------------------------------------------------
  const dust = createVolumetricFogVolume({
    size: [X1 - X0, H, Z1 - Z0],
    position: [(X0 + X1) / 2, H / 2, (Z0 + Z1) / 2],
    colour: '#efe3cf',
    config: { steps: 24, density: 0.05, scattering: 1.2, noiseScale: 0.6, noiseSpeed: 0.03, heightFade: 0.1, edgeSoftness: 0.05 },
    lightsNode: lights([sky.sun, deskLamp.light, ...pools.dynamic]),
    context: ctx,
  });
  if (volumetricScene) volumetricScene.add(dust.mesh);

  const volumes = createLightingVolumes({
    zones: [{ id: 'room', box: [X0, 0, Z0, X1, H, Z1], fade: 0.6, exposure: 1, fogDensityScale: 0.2 }],
  });

  // --- Assets -----------------------------------------------------------------------------------
  const glowingMeshes = [];
  const ready = assets ? loadAssets() : Promise.resolve();

  async function loadAssets() {
    const anisotropy = 8;
    const sets = await Promise.all(Object.values(SURFACES).map((s) => assets.textureSet(s.id, { anisotropy })));
    const byKind = Object.fromEntries(Object.keys(SURFACES).map((k, i) => [k, sets[i]]));
    for (const m of Object.values(mats)) texturize(m, byKind[m.userData.surface], SURFACES[m.userData.surface]);

    const ids = ['metal_office_desk', 'desk_lamp_arm_01', 'vintage_oil_lamp', 'brass_vase_01', 'brass_goblets',
      'book_encyclopedia_set_01', 'marble_bust_01', 'ArmChair_01', 'wooden_bookshelf_worn', 'wall_clock', 'fancy_picture_frame_01', 'brass_pan_01'];
    const models = Object.fromEntries((await Promise.all(ids.map((id) => assets.model(id)))).map((m, i) => [ids[i], m]));
    const onDesk = (p) => ({ ...p, at: [p.at[0], DESK_TOP, p.at[2]] });
    place(models.metal_office_desk, P.desk);
    place(models.desk_lamp_arm_01, onDesk(P.deskLamp), { emitter: /light/i, glow: '#ffd7a0', level: 0.5 });
    place(models.vintage_oil_lamp, onDesk(P.oilLamp), { reflective: true, emitter: /flame/i, glow: '#ffb466', level: 0 });
    models.vintage_oil_lamp.traverse((o) => { if (o.isMesh && /flame/i.test(o.material.name)) flameMesh = o; });
    place(models.brass_vase_01, onDesk(P.vase), { reflective: true });
    place(models.brass_goblets, onDesk(P.goblets), { reflective: true });
    // A polished pan stood on its rim against the wall, its flat inside turned to mirror the window into
    // the `desk` camera: the round, tarnished vase and goblets put the window at their silhouettes.
    place(models.brass_pan_01, { at: [P.pan.at[0], DESK_TOP + P.pan.lift, P.pan.at[2]], facing: P.pan.facing, scale: P.pan.scale }, { reflective: true, mirror: true });
    place(models.book_encyclopedia_set_01, onDesk(P.deskBooks));
    for (const shelf of P.shelfBooks) place(models.book_encyclopedia_set_01.clone(), shelf);
    place(models.marble_bust_01, { at: [S.at[0], S.size[1], S.at[2]], rotY: P.bust.rotY });
    place(models.ArmChair_01, P.armchair);
    place(models.wooden_bookshelf_worn, P.bookshelf);
    place(models.wall_clock, P.clock);
    place(models.fancy_picture_frame_01, P.picture);

    // The bust takes the kit's subsurface material with its own maps; the oil lamp's chimney is glass.
    models.marble_bust_01.traverse((o) => {
      if (!o.isMesh) return;
      const old = o.material;
      o.material = createSubsurfaceMaterial({
        name: 'room-marble-bust',
        map: old.map,
        normalMap: old.normalMap,
        env,
        lightSets,
        // The kit's scatter term is unshadowed emission keyed to the sun direction; with the camera looking
        // toward the window its back lobe lit the whole bust evenly and erased the terminator. A small,
        // tight lobe keeps the glow at the lit edge, so the bust reads with a lit and a shadowed side.
        config: { colour: '#e9e4dc', scatterColor: '#f0c4a8', roughness: 0.42, scale: 0.2, power: 8, wrap: 0.25 },
        context: ctx,
      });
      o.material.envMapIntensity = SKY_CUT;
      interiorMaterials.add(o.material);
    });
    models.vintage_oil_lamp.traverse((o) => {
      if (!o.isMesh || !/glass/i.test(o.material.name)) return;
      o.material = createGlassMaterial({
        name: 'room-oil-lamp-chimney',
        colour: '#fffaf2',
        attenuationColor: '#ffe6c4',
        thickness: 0.04,
        roughness: 0.03,
        dispersion: 0.1,
        env,
        lightSets,
      });
      // Reflective: keeps full environment intensity, bound to the room's reflection probe by the host.
      o.material.envMapIntensity = 1;
    });
  }

  /**
   * Swaps a shell material's flat colour for its texture set read in world space: `albedo` scales the
   * base colour, `saturation` pulls it toward its own luminance, `tint` multiplies it, `roughness` remaps the packed roughness
   * channel to that range, and `ao: false` ignores a packed AO channel that does not hold AO.
   */
  function texturize(m, set, { tile, roughness = [0, 1], albedo: gain = 1, saturation = 1, tint = null, ao = true, turn = false }) {
    const at = worldUV(tile, turn);
    const albedo = texture(set.map, at).bias(ctx.mip.bias);
    const normal = texture(set.normalMap, at).bias(ctx.mip.bias);
    const arm = texture(set.armMap, at).bias(ctx.mip.bias);
    let base = albedo.rgb;
    if (saturation !== 1) base = mix(vec3(luminance(base)), base, saturation);
    if (tint) base = base.mul(vec3(...tint));
    if (gain !== 1) base = base.mul(gain).min(0.85);
    m.color.set('#ffffff');
    m.colorNode = vec4(base, 1);
    m.normalNode = normalMap(normal.rgb);
    m.roughnessNode = arm.g.mul(roughness[1] - roughness[0]).add(roughness[0]);
    m.metalnessNode = arm.b;
    if (ao) m.aoNode = arm.r;
    // The path tracer's stand-in reads the plain maps: give it the remapped roughness (the middle of the
    // range) and a grey tint for the albedo gain, so the reference roughly matches the raster look.
    const grey = Math.min(gain, 1.6) * (saturation < 1 ? 0.95 : 1);
    m.userData.trace = { map: set.map, normalMap: set.normalMap, color: new THREE.Color(grey, grey, grey), roughness: (roughness[0] + roughness[1]) / 2, metalness: 0 };
    m.needsUpdate = true;
  }

  /**
   * Adds a loaded prop at `at` turned by `rotY`, prepares it for the kit and registers its meshes. A
   * `reflective` prop keeps full environment intensity (the host binds the room's reflection probe to it)
   * and is left out of the sky cut.
   */
  function place(model, { at, rotY = 0, facing = null, scale = 1 }, { reflective: shiny = false, mirror = false, emitter = null, glow = '#ffffff', level = 1 } = {}) {
    model.position.set(...at);
    model.rotation.y = rotY;
    model.scale.setScalar(scale);
    if (facing) {
      // Stand the model up: its +y (a pan's inside) along `facing`, its -z (the handle) as near up as
      // that allows.
      const n = new THREE.Vector3(...facing).normalize();
      const u = UP.clone().addScaledVector(n, -n.dot(UP)).normalize();
      const z = u.clone().negate();
      model.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(n, z), n, z));
    }
    scene.add(model);
    // An emitter (the lamp bulb, the oil-lamp flame) is set to a warm glow that does not clip, before the
    // kit sorts glowing meshes, and casts no shadow: the practical's light sits inside it.
    const emitters = new Set();
    if (emitter) {
      model.traverse((o) => {
        if (!o.isMesh || !emitter.test(o.material.name)) return;
        o.material.emissive.set(glow);
        o.material.emissiveIntensity = level;
        emitters.add(o);
      });
    }
    const prep = prepareGLTF(model, null, { env, lightsNode: roomLights, context: ctx });
    for (const o of emitters) o.castShadow = false;
    prep.staticMeshes = prep.staticMeshes.filter((o) => !emitters.has(o));
    model.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m) continue;
        if (m.isNodeMaterial && !m.lightsNode) m.lightsNode = roomLights;
        m.envMapIntensity = shiny ? 1 : SKY_CUT;
        // Polished brass: the scanned roughness maps read as a dull satin. A factor of 0.2 keeps the map's
        // variation. (A chrome ball with the same probe shows the window and the barred patch sharply; on
        // the brass, from `desk`, the window falls near the props' silhouettes and the patina hides it.)
        if (shiny && m.metalnessMap && !/glass|flame/i.test(m.name)) {
          m.roughness = 0.2;
          // prepareGLTF recorded the path tracer's stand-in before this polish.
          if (m.userData.trace) m.userData.trace.roughness = 0.2;
        }
        // The mirror prop is polished flat: no colour, roughness, metal or normal map, so the scorch marks,
        // patina and dents do not break the window's reflection up.
        if (mirror) {
          m.roughnessMap = null;
          m.roughness = 0.03;
          // The scan's metal map marks the worn inside as dull, non-metal: polished, it is all metal.
          m.metalnessMap = null;
          m.metalness = 1;
          // Its colour map is a scorched, grey pan bottom; polished brass is one even colour.
          m.map = null;
          m.color.set('#e9c27c');
          m.normalMap = null;
          // The scan's bottom is not quite flat and its smoothed normals bowed the window's bars: the
          // inside shades as the flat face it is (the pan's own up axis, in view space).
          m.normalNode = cameraViewMatrix.mul(vec4(modelNormalMatrix.mul(vec3(0, 1, 0)), 0)).xyz.normalize();
          m.needsUpdate = true;
          // The path tracer's stand-in, recorded by prepareGLTF before the polish, gets the same finish.
          if (m.userData.trace) {
            const { map: _map, normalMap: _normalMap, ...rest } = m.userData.trace;
            m.userData.trace = { ...rest, color: m.color.clone(), roughness: 0.03, metalness: 1 };
          }
        }
        if (!shiny) interiorMaterials.add(m);
      }
    });
    if (shiny) reflective.push(model);
    stillMeshes.push(...prep.staticMeshes);
    depthMeshes.push(...prep.staticMeshes);
    glowingMeshes.push(...prep.glowingMeshes);
  }

  return {
    stillMeshes,
    depthMeshes,
    glowingMeshes,
    mirrorMoving: [sky.dome],
    mirrorLamps: pools.dynamic,
    mirrorPlane: 0.01,
    volumetricVolumes: [dust],
    volumes,
    ready,
    probeGrid,
    reflectionProbes: [{ probe: reflectionProbe, objects: reflective }],
    // The reflective props are hidden while the grid bakes and the probe captures, so they do not
    // reflect themselves with the previous capture.
    bakeHidden: () => reflective,
    api: {
      /** Cut (true) or restore (false) image-based sky light on every interior surface. */
      setSkyCut(on) {
        for (const m of interiorMaterials) m.envMapIntensity = on ? SKY_CUT : 1;
      },
    },
    onSpotLightToggle: (on) => { lampOn = on; },
    update(t, dt, camera, contactGroup) {
      // Oil-lamp flicker (two detuned sines), scaled by how far the sun has gone down: out in
      // daylight (the sun's own strength), lit at dusk and through the night (the moon is not shown).
      const sunUp = (sky.uniforms?.sunShown?.value ?? 1) > 0.5 && sky.sun.intensity > 0;
      const evening = sunUp ? 1 - THREE.MathUtils.smoothstep(sky.sun.intensity, 0.4, 2.4) : 1;
      const flicker = 0.86 + 0.1 * Math.sin(t * 7.9) + 0.06 * Math.sin(t * 17.3 + 1.3);
      flame.strength = 0.8 * evening * flicker;
      // The desk lamp burns all day but is turned down while the sun is up, so by day its pool is a faint
      // warm spot and from dusk it is the key.
      deskLamp.setIntensity(lampOn ? LAMP_INTENSITY * (0.35 + 0.65 * evening) : 0);
      if (flameMesh) {
        flameMesh.visible = evening > 0.02;
        flameMesh.material.emissiveIntensity = 0.9 * evening * flicker;
      }
      contactGroup.begin();
      // Under each of the desk's two pedestals: one footprint the desk's size would darken the sun patch.
      for (const side of [-0.72, 0.72]) contactGroup.add(P.desk.at[0] + side, 0, P.desk.at[2], 0.48, 0, 0.6);
      contactGroup.add(P.armchair.at[0], 0, P.armchair.at[2], 0.6, 0, 0.7);
      contactGroup.add(S.at[0], 0, S.at[2], 0.32, 0, 0.7);
      lamps.update(camera, dt);
    },
  };
}
