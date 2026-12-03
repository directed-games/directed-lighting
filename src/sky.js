// Original procedural WebGPU TSL sky dome (gradient, sun disc & Mie glow, wind-steered FBM clouds,
// subtle cool indigo galactic mist, phased moon, and 3D procedural depth-sampled starfield via
// `createStarfield`), exponential height fog with wind-drifting ground banks & sun scatter,
// cascaded directional sun shadow (`CSMShadowNode`), PMREM environment generator, and GPU dust motes.
import * as THREE from 'three/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import {
  Fn, uniform, vec2, vec3, vec4, float, mix, smoothstep, max, dot, normalize, exp, sqrt, clamp, positionWorld, positionLocal, cameraPosition, time,
  mx_fractal_noise_float, fog, instancedBufferAttribute, uv, sin, fract, abs, select, If, Loop,
} from 'three/tsl';
import { WIND } from './wind.js';
import { defaultContext } from './context.js';
import { createStarfield, STARFIELD_DEFAULTS } from './starfield.js';

export const ATMOSPHERE = {
  haze: '#e2a67c',
  density: 0.0034,
  falloff: 0.04,
  sunScatter: 0.75,
  max: 0.88,
  skyGain: 1.0,
  skyTint: [1.04, 0.98, 0.90],
  clouds: { scale: 0.9, lit: '#ffd3b0', shade: '#7b6b7a', speed: 0.035, change: 0.012 },
  paleBlue: { top: [0.34, 0.56, 1.0], horizon: [0.7, 0.8, 0.97], haze: [0.72, 0.8, 0.92], tint: 0.85 },
  // Clean single moon (no Perseus dual-moon / black-hole lore)
  moons: [
    { azimuth: 58, elevation: 24, size: 2.6, colour: '#eef0f6' },
  ],
  dust: { count: 2600, box: 40, height: 9, size: 0.016, drift: [WIND.toward[0] * 0.55, 0.05, WIND.toward[1] * 0.55], brightness: 1.5, seed: 7 },
  hazeCards: { count: 26, size: 34, opacity: 0.085, span: 190, offset: [5, -8] },
  starfield: { ...STARFIELD_DEFAULTS },
  pole: 35,
  // Subtle cool indigo-silver celestial nebula band behind the 3D procedural stars
  nebula: {
    tilt: 0.58,
    width: 0.24,
    intensity: 0.14,
    tintA: [0.16, 0.24, 0.44],
    tintB: [0.32, 0.36, 0.58],
  },
  envSize: 128,
  dome: 5000,
};

export const DEFAULT_LIGHT = {
  sun: { toward: [-0.45, 0.72, 0.53], colour: '#ffc796', intensity: 5.0 },
  sky: { top: '#c29a8e', horizon: '#f6cba4', ground: '#b48a64', glow: 1.4, irradiance: 1.6 },
};

export const PROBES = { cubemapSize: 8, near: 0.2, far: ATMOSPHERE.dome * 1.25, atLightmapLevel: true };
export const SUN_SHADOW = { margin: 120, bias: -0.0006, normalBias: 0.05, radius: 2.5 };

/**
 * Hillaire EGSR 2020 Earth atmosphere physical parameters (in km⁻¹ and km).
 * Exposed as live uniforms when `model: 'physical'` is enabled so artists can also tune
 * alien or stylized atmospheres without recompiling shaders.
 */
export const PHYSICAL_SKY_DEFAULTS = {
  planetRadiusKm: 6360,
  atmosphereHeightKm: 100,
  rayleighScaleKm: 8.0,
  mieScaleKm: 1.2,
  rayleigh: [5.802e-3, 13.558e-3, 33.1e-3],
  mie: 3.996e-3,
  mieAbsorption: 0.444e-3,
  mieG: 0.8,
  ozone: [0.650e-3, 1.881e-3, 0.085e-3],
  multiScatter: 0.35,
  sunIntensity: 16.0,
  groundAlbedo: [0.22, 0.2, 0.18],
  steps: 10,
};

/** Default atmospheric tuning for the 0..1 sandstorm control (`sky.setSandstorm` / `rig.setSandstorm`). */
export const SANDSTORM_DEFAULTS = {
  color: '#d8a876',
  sunPale: '#f0dfc8',
  sunDim: 0.68,
  sunPaleMix: 0.55,
  fogBoost: 6.5,
  fogMax: 0.97,
  mieBoost: 0.022,
};

/**
 * Physical daylight air-mass parameters (adapted from mrdoob, Codevember 2026 Day 19, MIT).
 * Models a 5,778 K solar photosphere at 128,000 lux TOA dimmed per channel along Kasten-Young air mass.
 */
export const PHYSICAL_SUN_DEFAULTS = {
  solarLux: 128000,
  solarKelvin: 5778,
  skyKelvin: 13000,
  wavelengths: [0.61, 0.55, 0.465],
  turbidity: 0.045,
  angstrom: 1.3,
  ozone: 0.29,
  ozoneAbsorption: [0.12, 0.085, 0.01],
  referenceElevation: 60,
};

/**
 * Converts a correlated colour temperature in kelvin (1,667–25,000 K) to unit-luminance
 * linear Rec. 709 RGB (Kang et al. 2002; adapted from mrdoob, Codevember 2026 Day 19, MIT).
 */
export function kelvinToLinear(kelvin, target = new THREE.Color()) {
  const T = Math.max(1667, Math.min(25000, kelvin));
  const t = 1e3 / T, t2 = t * t, t3 = t2 * t;
  const x = T <= 4000
    ? -0.2661239 * t3 - 0.234358 * t2 + 0.8776956 * t + 0.17991
    : -3.0258469 * t3 + 2.1070379 * t2 + 0.2226347 * t + 0.24039;
  const x2 = x * x, x3 = x2 * x;
  const y = T <= 2222
    ? -1.1063814 * x3 - 1.3481102 * x2 + 2.18555832 * x - 0.20219683
    : T <= 4000
      ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
      : 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - 0.37001483;
  const X = x / y, Z = (1 - x - y) / y;
  const r = Math.max(0, 3.2404542 * X - 1.5371385 - 0.4985314 * Z);
  const g = Math.max(0, -0.969266 * X + 1.8760108 + 0.041556 * Z);
  const b = Math.max(0, 0.0556434 * X - 0.2040259 + 1.0572252 * Z);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b || 1;
  return target.setRGB(r / luminance, g / luminance, b / luminance);
}

/**
 * Clear-sky horizontal illuminance in lux at `elevationDeg` (Krochmann & Seidl;
 * adapted from mrdoob, Codevember 2026 Day 19, MIT).
 */
export function clearSkyIlluminance(elevationDeg) {
  const s = Math.max(0, Math.sin(elevationDeg * Math.PI / 180));
  return (0.8 + 15.5 * Math.sqrt(s)) * 1000;
}

const _refColor = new THREE.Color();

/**
 * Physical direct sunlight colour (unit-luminance linear RGB) and illuminance (lux + normalized 0..~1)
 * from solar elevation in degrees via Kasten-Young air mass and Rayleigh/Mie/Ozone transmittance
 * (adapted from mrdoob, Codevember 2026 Day 19, MIT).
 */
export function sunlightAtElevation(elevationDeg, {
  color = new THREE.Color(),
  solarLux = PHYSICAL_SUN_DEFAULTS.solarLux,
  solarKelvin = PHYSICAL_SUN_DEFAULTS.solarKelvin,
  wavelengths = PHYSICAL_SUN_DEFAULTS.wavelengths,
  turbidity = PHYSICAL_SUN_DEFAULTS.turbidity,
  angstrom = PHYSICAL_SUN_DEFAULTS.angstrom,
  ozone = PHYSICAL_SUN_DEFAULTS.ozone,
  ozoneAbsorption = PHYSICAL_SUN_DEFAULTS.ozoneAbsorption,
  referenceElevation = PHYSICAL_SUN_DEFAULTS.referenceElevation,
} = {}) {
  const transmit = (deg, target) => {
    const h = Math.max(0, deg);
    const airMass = 1 / (Math.sin(h * Math.PI / 180) + 0.50572 * (h + 6.07995) ** -1.6364);
    kelvinToLinear(solarKelvin, target);
    const tr = wavelengths.map((l, i) => Math.exp(-(0.008735 * l ** -4.08 + turbidity * l ** -angstrom + ozone * ozoneAbsorption[i]) * airMass));
    target.setRGB(target.r * tr[0], target.g * tr[1], target.b * tr[2]);
    const lum = 0.2126 * target.r + 0.7152 * target.g + 0.0722 * target.b || 1e-6;
    target.multiplyScalar(1 / lum);
    return { lum, airMass };
  };
  const { lum, airMass } = transmit(elevationDeg, color);
  const ref = transmit(referenceElevation, _refColor);
  const illuminance = elevationDeg > 0 ? solarLux * lum : 0;
  const normalized = elevationDeg > 0 ? lum / Math.max(1e-6, ref.lum) : 0;
  return { illuminance, normalized, airMass, color };
}

const lin = (hex) => { const c = new THREE.Color(hex); return vec3(c.r, c.g, c.b); };

function mergeAtmosphere(overrides) {
  if (!overrides) return ATMOSPHERE;
  return {
    ...ATMOSPHERE,
    ...overrides,
    clouds: { ...ATMOSPHERE.clouds, ...(overrides.clouds || {}) },
    paleBlue: { ...ATMOSPHERE.paleBlue, ...(overrides.paleBlue || {}) },
    dust: { ...ATMOSPHERE.dust, ...(overrides.dust || {}) },
    hazeCards: { ...ATMOSPHERE.hazeCards, ...(overrides.hazeCards || {}) },
    starfield: overrides.starfield === null ? null : { ...ATMOSPHERE.starfield, ...(overrides.starfield || {}) },
    nebula: overrides.nebula === null ? null : { ...ATMOSPHERE.nebula, ...(overrides.nebula || {}) },
  };
}

/**
 * Builds the procedural sky dome, 3D depth-sampled procedural starfield, height fog,
 * directional sun/moon light (with optional CSM), and PMREM environment generator.
 */
export function createSky(scene, renderer, lightInput = DEFAULT_LIGHT, quality = {}, {
  atmosphere: atmosphereOverrides = null,
  shadowConfig = SUN_SHADOW,
  wind = WIND,
  context: ctx = defaultContext,
  worldScale = 1,
  sun: sunInput = null,
  ledger = null,
  model = 'stylized',
  physicalSky = null,
} = {}) {
  const A = mergeAtmosphere(atmosphereOverrides);
  const PS = { ...PHYSICAL_SKY_DEFAULTS, ...(physicalSky || {}) };
  const WS = worldScale;
  const light = {
    sun: { ...DEFAULT_LIGHT.sun, ...(lightInput && lightInput.sun) },
    sky: { ...DEFAULT_LIGHT.sky, ...(lightInput && lightInput.sky) },
  };
  const sunDir = new THREE.Vector3(...light.sun.toward).normalize();
  const uSun = uniform(sunDir.clone());
  const colourOf = (hex) => uniform(new THREE.Color(hex));
  const u = {
    density: uniform(A.density / WS),
    clouds: uniform(quality.clouds !== false ? 1 : 0),
    gain: uniform(A.skyGain),
    top: colourOf(light.sky.top),
    horizon: colourOf(light.sky.horizon),
    ground: colourOf(light.sky.ground),
    glow: uniform(light.sky.glow),
    sunColour: colourOf(light.sun.colour),
    sunShown: uniform(1),
    // Twilight (setTwilight): while the moon is the light, the sky can still be lit by the sun below the horizon.
    twilightDir: uniform(sunDir.clone()),
    twilight: uniform(0),
    nightSky: uniform(1),
    haze: colourOf(A.haze),
    cloudLight: uniform(1),
    stars: uniform(0),
    air: uniform(1),
    spin: uniform(0),
    galaxy: uniform(1),
    cover: uniform(0.46),
    cloudy: uniform(1),
    murk: uniform(1),
    blue: uniform(0),
    fogScale: uniform(1),
    fogNoise: uniform(0.4),
    physicalMix: uniform(model === 'physical' ? 1 : 0),
    rayleigh: uniform(new THREE.Vector3(...PS.rayleigh)),
    mie: uniform(PS.mie),
    mieG: uniform(PS.mieG),
    ozone: uniform(new THREE.Vector3(...PS.ozone)),
    multiScatter: uniform(PS.multiScatter),
    physicalSunIntensity: uniform(PS.sunIntensity),
    sandstorm: uniform(0),
    sandstormColor: colourOf(SANDSTORM_DEFAULTS.color),
  };
  const sunColour = u.sunColour;

  const poleRad = THREE.MathUtils.degToRad(A.pole);
  const pole = new THREE.Vector3(0, Math.sin(poleRad), -Math.cos(poleRad)).normalize();
  const v3 = (v) => vec3(v.x, v.y, v.z);

  const celestial = Fn(([dir]) => {
    const k = v3(pole), c = u.spin.cos(), sn = u.spin.sin();
    return dir.mul(c).add(k.cross(dir).mul(sn)).add(k.mul(k.dot(dir)).mul(float(1).sub(c)));
  });

  // Subtle deep-space indigo-silver galactic haze band behind our 3D procedural starfield
  const N = A.nebula;
  const nebulaBand = N ? Fn(([cel]) => {
    const ct = Math.cos(N.tilt), st = Math.sin(N.tilt);
    const lat = cel.y.mul(ct).sub(cel.z.mul(st));
    const warp = mx_fractal_noise_float(cel.mul(2.8), 3, 2.0, 0.5).mul(0.08);
    const band = exp(lat.add(warp).div(N.width).pow(2).negate());
    const wisps = mx_fractal_noise_float(cel.mul(5.5), 4, 2.1, 0.55).mul(0.5).add(0.5);
    const rift = smoothstep(0.42, 0.62, mx_fractal_noise_float(cel.mul(7.2).add(11.3), 3, 2.0, 0.5).mul(0.5).add(0.5));
    const col = mix(vec3(...N.tintA), vec3(...N.tintB), wisps);
    return col.mul(band).mul(wisps.mul(0.8).add(0.25)).mul(float(1).sub(rift.mul(0.55))).mul(N.intensity);
  }) : null;

  const LUMA = vec3(0.2126, 0.7152, 0.0722), B = A.paleBlue;
  const day = smoothstep(0.3, 0.8, u.air), blueing = u.blue.mul(day);
  const toHue = (c, hue) => {
    const h = vec3(...hue), k = 1 / (hue[0] * 0.2126 + hue[1] * 0.7152 + hue[2] * 0.0722);
    return mix(c, h.mul(dot(c, LUMA).mul(k)), blueing);
  };

  // Cross-backend TSL Hillaire EGSR 2020 Rayleigh + Mie + Ozone atmospheric scattering (opt-in via `model: 'physical'`)
  // Radiance of the atmosphere along `dir`, lit from `sdir` (the sun, or the moon standing in for it at night).
  const physicalRadiance = Fn(([dir, sdir]) => {
    const Re = float(PS.planetRadiusKm);
    const Ra = float(PS.planetRadiusKm + PS.atmosphereHeightKm);
    const viewOrigin = vec3(0, Re.add(0.05), 0);
    const mu = dot(dir, sdir);
    const phaseR = float(3 / (16 * Math.PI)).mul(float(1).add(mu.mul(mu)));
    const g = u.mieG.clamp(-0.92, 0.92);
    const g2 = g.mul(g);
    const phaseM = float(1 / (4 * Math.PI)).mul(float(1).sub(g2)).div(float(1).add(g2).sub(g.mul(2).mul(mu)).max(1e-4).pow(1.5));

    // Ray-sphere exit distance against top of atmosphere
    const bAtm = dot(viewOrigin, dir);
    const cAtm = dot(viewOrigin, viewOrigin).sub(Ra.mul(Ra));
    const disc = bAtm.mul(bAtm).sub(cAtm).max(0);
    const tMax = bAtm.negate().add(sqrt(disc)).max(0.1).min(600);
    const steps = Math.max(4, Math.min(16, Math.round(PS.steps)));
    const dt = tMax.div(float(steps));

    const activeMie = u.mie.add(u.sandstorm.mul(SANDSTORM_DEFAULTS.mieBoost));
    const mieExt = activeMie.add(PS.mieAbsorption);
    const accum = vec3(0).toVar();
    const trans = vec3(1).toVar();

    Loop(steps, ({ i }) => {
      const t = float(i).add(0.5).mul(dt);
      const pos = viewOrigin.add(dir.mul(t));
      const h = pos.length().sub(Re).max(0);
      const dR = exp(h.div(PS.rayleighScaleKm).negate());
      const dM = exp(h.div(PS.mieScaleKm).negate());
      // Tent ozone layer centered at 25 km (width 15 km), giving physically authentic twilight blue hour
      const dO = clamp(float(1).sub(abs(h.sub(25)).div(15)), 0, 1);

      const sigmaS = u.rayleigh.mul(dR).add(vec3(activeMie.mul(dM)));
      const sigmaT = u.rayleigh.mul(dR).add(vec3(mieExt.mul(dM))).add(u.ozone.mul(dO)).max(1e-6);

      // Analytic Chapman-style optical depth along sun ray from sample altitude `h`
      const sunZenith = sdir.y.max(-0.18);
      const airMass = float(1).div(sunZenith.max(0.025).add(float(0.15).mul(sunZenith.max(0).mul(90).add(3.885).pow(-1.253)))).min(38);
      const odR = dR.mul(PS.rayleighScaleKm).mul(airMass);
      const odM = dM.mul(PS.mieScaleKm).mul(airMass);
      const odO = dO.mul(15).mul(airMass);
      const sunTrans = exp(u.rayleigh.mul(odR).add(vec3(mieExt.mul(odM))).add(u.ozone.mul(odO)).negate());
      const horizonMask = smoothstep(-0.08, 0.04, sdir.y);

      const single = u.rayleigh.mul(dR).mul(phaseR).add(vec3(activeMie.mul(dM).mul(phaseM))).mul(sunTrans).mul(horizonMask);
      // Isotropic multi-scattering approximation (Hillaire 2020 closed-form energy recovery)
      const ms = sigmaS.mul(float(1 / (4 * Math.PI))).mul(u.multiScatter).mul(horizonMask.mul(0.85).add(0.15));
      const stepTrans = exp(sigmaT.mul(dt).negate());
      const sint = single.add(ms).mul(float(1).sub(stepTrans)).div(sigmaT);
      accum.addAssign(trans.mul(sint));
      trans.mulAssign(stepTrans);
    });

    return accum.mul(u.physicalSunIntensity);
  });

  // The light's own sky (the day sky, or the night sky at 15% of it, lit from the moon), plus the twilight: the
  // sky lit by the sun after it has set. Without the second term the whole sky changed from a sunset to a night
  // sky in the one frame in which the light moved from the sun to the moon. `nightSky` holds the night sky back
  // while the twilight is still bright; by day (sunShown 1, nightSky 1) the factor is 1 as before.
  const physicalAtmos = Fn(([dir]) => {
    const skyRad = physicalRadiance(dir, uSun).mul(u.sunShown.mul(0.85).add(u.nightSky.mul(0.15))).toVar();
    If(u.twilight.greaterThan(0.001), () => {
      skyRad.addAssign(physicalRadiance(dir, u.twilightDir).mul(u.twilight));
    });
    const groundCol = vec3(...PS.groundAlbedo).mul(u.air.mul(0.85).add(0.15));
    return mix(skyRad, groundCol, float(1).sub(smoothstep(-0.08, 0.02, dir.y)));
  });

  const skyColour = Fn(([dir]) => {
    const up = dir.y;
    const body = mix(toHue(u.horizon, B.horizon), toHue(u.top, B.top), smoothstep(0.0, 0.55, up).pow(0.7));
    const below = mix(body, u.ground, float(1).sub(smoothstep(-0.12, 0.0, up)));
    const toward = max(dot(dir, uSun), 0);
    const glow = sunColour.mul(toward.pow(6).mul(u.glow.mul(0.55)).add(toward.pow(64).mul(1.4))).mul(u.sunShown);
    // The stylized sky's glow round a sun that has just set (the keyed sky colours carry the rest of a dusk).
    const towardSet = max(dot(dir, u.twilightDir), 0);
    const afterglow = sunColour.mul(towardSet.pow(6).mul(u.glow.mul(0.55)).add(towardSet.pow(64).mul(1.4))).mul(u.twilight).mul(smoothstep(-0.1, 0.0, u.twilightDir.y));
    const stylized = below.add(glow).add(afterglow);
    const colourVar = stylized.toVar();
    If(u.physicalMix.greaterThan(0.001), () => {
      colourVar.assign(mix(stylized, physicalAtmos(dir), u.physicalMix));
    });
    // Wind-steered multi-octave FBM clouds (skipped when clouds are off or below the horizon)
    const cover = float(0).toVar();
    If(u.clouds.mul(u.cloudy).greaterThan(0.001).and(up.greaterThan(0.02)), () => {
      const C = A.clouds;
      const cloudWind = ctx && ctx.wind ? ctx.wind.toward : vec2(wind.toward[0], wind.toward[1]);
      const plane = dir.xz.div(up.max(0.03)).mul(C.scale).sub(cloudWind.mul(time.mul(C.speed)));
      const n = mx_fractal_noise_float(vec3(plane, time.mul(C.change)), 4, 2.0, 0.55).mul(0.5).add(0.5);
      const cv = smoothstep(float(1).sub(u.cover), float(1.28).sub(u.cover), n).mul(smoothstep(0.02, 0.22, up)).mul(u.clouds).mul(u.cloudy);
      cover.assign(cv);
      const cloud = mix(lin(C.shade), lin(C.lit).mul(1.25), smoothstep(-0.1, 0.9, toward).mul(0.75).add(n.mul(0.25))).mul(u.cloudLight);
      colourVar.assign(mix(colourVar, cloud, cv.mul(0.8)));
    });

    // Crisp sun disc (veiled into a pale dusty orb during sandstorm)
    const storm = u.sandstorm;
    const discFade = float(1).sub(storm.mul(0.82));
    colourVar.addAssign(sunColour.mul(smoothstep(0.99975, 0.99992, dot(dir, uSun)).mul(22)).mul(discFade).mul(u.sunShown).mul(smoothstep(-0.02, 0.02, up)));
    // The upper limb of a sun that is setting: it sinks behind the horizon instead of going out at once.
    colourVar.addAssign(sunColour.mul(smoothstep(0.99975, 0.99992, dot(dir, u.twilightDir)).mul(22)).mul(discFade).mul(u.twilight).mul(smoothstep(-0.02, 0.02, up)));

    // Subtle deep-space nebula band at night (behind our 3D procedural starfield)
    if (nebulaBand) {
      const night = u.stars.mul(smoothstep(0.02, 0.18, up)).mul(float(1).sub(cover)).mul(float(1).sub(storm)).mul(u.galaxy);
      If(night.greaterThan(0.001), () => { colourVar.addAssign(nebulaBand(celestial(dir)).mul(night)); });
    }

    // Phased moon disc with subtle surface maria (skip 3D FBM outside the disc)
    for (const m of A.moons || []) {
      const a = THREE.MathUtils.degToRad(m.azimuth), e = THREE.MathUtils.degToRad(m.elevation);
      const md = vec3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
      const cosR = Math.cos(THREE.MathUtils.degToRad(m.size / 2));
      const d = dot(dir, md);
      const disc = smoothstep(cosR, cosR + (1 - cosR) * 0.14, d);
      If(disc.greaterThan(0.001), () => {
        const side = dot(normalize(dir.sub(md)), normalize(uSun.sub(md))).mul(0.5).add(0.5);
        const mottled = mx_fractal_noise_float(dir.mul(240 / m.size), 3, 2.0, 0.5).mul(0.14).add(0.88);
        colourVar.assign(mix(colourVar, lin(m.colour).mul(mottled).mul(0.9), disc.mul(smoothstep(0.18, 0.78, side)).mul(0.92).mul(float(1).sub(cover)).mul(discFade)));
      });
    }
    const tinted = colourVar.mul(mix(vec3(...A.skyTint), vec3(1, 1, 1), blueing.mul(B.tint)));
    // Sandstorm sky wash: desaturates zenith blue into warm dust and widens pale solar glare (zero cost at storm=0).
    const stormLit = u.sandstormColor.mul(u.air.mul(0.85).add(0.15));
    const stormWash = storm.mul(mix(float(0.88), float(0.58), smoothstep(0.0, 0.7, up)));
    const stormAureole = stormLit.mul(1.35).mul(toward.pow(4).mul(0.65)).mul(storm).mul(u.sunShown);
    return mix(tinted, stormLit, stormWash).add(stormAureole).mul(u.gain);
  });

  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(A.dome, 48, 24),
    new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false }),
  );
  dome.material.colorNode = vec4(skyColour(normalize(positionLocal)), 1);
  // Infinity-parallax rotational velocity in scenePass MRT without touching material.mrtNode
  // (keeps non-MRT passes such as PMREMGenerator.fromScene and ReflectionProbe safe).
  dome.material.userData.worldVelocity = 'sky';
  dome.frustumCulled = false;
  dome.renderOrder = 1000;
  dome.name = 'sky';
  scene.add(dome);

  // 3D depth-sampled procedural starfield mounted in the scene, synced to sky's live night & spin uniforms
  const starfield = A.starfield ? createStarfield(scene, {
    ...A.starfield,
    visibilityUniform: u.stars,
    spinUniform: u.spin,
    pole,
  }) : null;

  const fogFactor = Fn(([at, eye]) => {
    const ray = at.sub(eye), dist = ray.length(), dy = ray.y.div(dist.max(0.001));
    const b = float(A.falloff / WS);
    // Taylor-safe Quilez analytical exponential height-fog integral: eliminates horizontal-ray (dy -> 0) seam.
    const x = b.mul(dy).mul(dist);
    const taylor = float(1).sub(x.mul(0.5)).add(x.mul(x).div(6)).sub(x.mul(x).mul(x).div(24));
    const safeX = select(abs(x).lessThan(1e-4), float(1), x);
    const ratio = select(abs(x).lessThan(1e-4), taylor, float(1).sub(exp(x.negate().clamp(-40, 40))).div(safeX));
    const stormDensity = float(1).add(u.sandstorm.mul(u.sandstorm).mul(SANDSTORM_DEFAULTS.fogBoost));
    const amount = u.density.mul(u.murk).mul(u.fogScale).mul(stormDensity).mul(exp(eye.y.mul(b).negate().clamp(-40, 40))).mul(dist).mul(ratio);
    const modulated = amount.toVar();
    // Skip 3-octave 3D MaterialX FBM on every scene fragment when fog noise is zero or above the ground band.
    If(u.fogNoise.greaterThan(0.001), () => {
      const midPt = eye.add(ray.mul(0.45));
      const lowBand = float(1).sub(smoothstep(1.0 * WS, 14.0 * WS, midPt.y));
      If(lowBand.greaterThan(0.001), () => {
        const wDir = ctx && ctx.wind ? ctx.wind.toward : vec2(wind.toward[0], wind.toward[1]);
        const windDrift = vec3(wDir.x.mul(0.45), 0.02, wDir.y.mul(0.45)).mul(time);
        const bank = mx_fractal_noise_float(midPt.mul(0.045 / WS).sub(windDrift), 3, 2.0, 0.5).mul(0.5).add(0.5);
        modulated.assign(amount.mul(mix(float(1), bank.mul(1.35).add(0.35), u.fogNoise.mul(lowBand))));
      });
    });
    const maxFog = mix(float(A.max), float(SANDSTORM_DEFAULTS.fogMax), u.sandstorm);
    return float(1).sub(exp(modulated.negate())).clamp(0, maxFog);
  });
  const fogColour = Fn(([at, eye]) => {
    const dir = normalize(at.sub(eye));
    const scatterPow = mix(float(5), float(2.5), u.sandstorm);
    // Toward the moon the haze darkens (sunShown 0); that comes in with the night sky, not at once.
    const toward = max(dot(dir, uSun), 0).pow(scatterPow).mul(A.sunScatter).mul(mix(u.nightSky, float(1), u.sunShown));
    const baseHaze = mix(toHue(u.haze, B.haze), u.sandstormColor.mul(u.air.mul(0.85).add(0.15)), u.sandstorm.mul(0.9));
    // Haze toward a sun that has just set keeps its colour while the twilight lasts.
    const towardSet = max(dot(dir, u.twilightDir), 0).pow(scatterPow).mul(A.sunScatter).mul(u.twilight);
    return mix(mix(baseHaze, sunColour.mul(1.15).mul(u.sunShown), toward), sunColour.mul(1.15), towardSet).mul(u.gain);
  });
  scene.fogNode = quality.fog !== false ? fog(fogColour(positionWorld, cameraPosition), fogFactor(positionWorld, cameraPosition)) : null;

  const shadowMap = quality.shadowMap || 2048;
  const reach = (quality.shadowReach || 120) * WS;
  if (sunInput !== null && sunInput !== false && !(sunInput && sunInput.isDirectionalLight)) {
    throw new Error(`createSky: sun must be null, false or a THREE.DirectionalLight, got ${String(sunInput)}. Pass null for the kit's own sun, false for none, or the game's DirectionalLight to drive it.`);
  }
  // `kitSun` is the light this sky created (null once it drives a game light); `sun` is the light it drives.
  let kitSun = null;
  let sun = null;

  // Points `light`'s shadow at the sky's reach and cascades. Writes on a game light go through `ledger`.
  function configure(next, game) {
    const write = (target, key, value) => {
      if (game && ledger) ledger.set(target, key, value);
      else target[key] = value;
    };
    if (game && ledger) {
      // Per-frame writes (setLight, follow) land on colour, intensity and positions: keep their originals once.
      const target = next.target;
      const saved = {
        colour: next.color.clone(), intensity: next.intensity,
        position: next.position.clone(), targetPosition: target.position.clone(),
      };
      ledger.add({
        // Colour, intensity and positions are rewritten next frame; the shadow bounds the ledger just
        // reapplied need a fresh projection, since ShadowNode only rebuilds it once, in setup.
        apply() { next.shadow.camera.updateProjectionMatrix(); },
        revert() {
          next.color.copy(saved.colour);
          next.intensity = saved.intensity;
          next.position.copy(saved.position);
          target.position.copy(saved.targetPosition);
          next.shadow.camera.updateProjectionMatrix();
          target.updateMatrixWorld();
        },
      });
      // follow() moves the target in world space, so it has to sit at the scene root.
      if (!target.parent) {
        ledger.add({ apply() { scene.add(target); }, revert() { scene.remove(target); } });
      } else if (target.parent !== scene) {
        const own = new THREE.Object3D();
        own.name = 'sun-target';
        scene.add(own);
        ledger.set(next, 'target', own);
      }
    }
    write(next, 'castShadow', true);
    write(next.shadow.mapSize, 'x', shadowMap);
    write(next.shadow.mapSize, 'y', shadowMap);
    const cam = next.shadow.camera;
    for (const [key, value] of Object.entries({ left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 420 * WS })) write(cam, key, value);
    cam.updateProjectionMatrix();
    write(next.shadow, 'bias', shadowConfig.bias);
    write(next.shadow, 'normalBias', shadowConfig.normalBias);
    write(next.shadow, 'radius', shadowConfig.radius);

    if ((quality.cascades || 1) > 1) {
      const near = quality.shadowSplit && quality.shadowSplit * WS;
      const csm = new CSMShadowNode(next, {
        cascades: quality.cascades,
        maxFar: quality.shadowFar ? quality.shadowFar * WS : reach,
        lightMargin: shadowConfig.margin * WS,
        mode: near ? 'custom' : 'practical',
        customSplitsCallback: (n, nearPlane, far, breaks) => {
          for (let i = 1; i < n; i++) breaks.push(Math.min(0.9, (near * (far / near) ** ((i - 1) / Math.max(1, n - 1))) / far));
          breaks.push(1);
        },
      });
      csm.fade = true;
      write(next.shadow, 'shadowNode', csm);
    }
  }

  if (sunInput && sunInput.isDirectionalLight) {
    sun = sunInput;
    configure(sun, true);
  } else {
    sun = kitSun = new THREE.DirectionalLight(light.sun.colour, light.sun.intensity);
    if (sunInput === false) {
      // No sun in the frame: daylight still drives sky colours through setLight, but nothing lights or shadows.
      sun.castShadow = false;
    } else {
      configure(sun, false);
      scene.add(sun, sun.target);
    }
  }

  const followed = new THREE.Vector3(), centred = new THREE.Vector3();
  const aim = new THREE.Vector3(), from = new THREE.Vector3();
  // Sets `object`'s local position so it sits at `world`, whatever its parent's transform.
  const place = (object, world) => {
    object.position.copy(world);
    // Refresh only the parent's ancestor chain, never its other children (the whole scene for a root light).
    const parent = object.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      parent.worldToLocal(object.position);
    }
  };
  /**
   * Centres the sun's shadow on `target` and the dome and starfield on `eye` (default `target`). Pass the
   * camera's world position as `eye`: the dome only fits inside camera.far when it is centred on the camera.
   */
  function follow(target, eye = target) {
    followed.copy(target);
    centred.copy(eye);
    const snap = (reach * 2) / shadowMap * 4;
    aim.set(Math.round(target.x / snap) * snap, 0, Math.round(target.z / snap) * snap);
    from.copy(aim).addScaledVector(sunDir, 200 * WS);
    place(sun.target, aim);
    place(sun, from);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
    dome.position.copy(eye);
    if (starfield) starfield.follow(eye);
  }
  follow(new THREE.Vector3());

  let radius = A.dome;
  /** Fits the dome, starfield and PMREM capture to `r` world units (the rig keeps `r` inside camera.far). */
  function setRadius(r) {
    radius = r;
    dome.scale.setScalar(r / A.dome);
    if (starfield) starfield.setScale(r / A.dome);
  }

  let env = null;
  function environment(refresh = false) {
    if (env && !refresh) return env.target.texture;
    if (!env) {
      const skyScene = new THREE.Scene();
      // Dedicated MRT-free clone for PMREM capture so external mrtNode overrides on dome.material
      // can never produce an empty WGSL OutputType struct inside PMREMGenerator.fromScene.
      const envMat = dome.material.clone();
      envMat.mrtNode = null;
      const mesh = new THREE.Mesh(dome.geometry, envMat);
      skyScene.add(mesh);
      env = { scene: skyScene, mesh, material: envMat, pmrem: new THREE.PMREMGenerator(renderer), target: null };
    }
    env.mesh.scale.copy(dome.scale);
    const galaxy = u.galaxy.value;
    u.galaxy.value = 0;
    env.target = env.pmrem.fromScene(env.scene, 0, 1, radius * 1.2, { size: A.envSize, renderTarget: env.target });
    u.galaxy.value = galaxy;
    return env.target.texture;
  }

  // Multiplies the sun intensity and sky gain (post: 'none' matches them to the game's exposure),
  // and applies non-compounding sandstorm sun dimming + pale dust shift.
  const baseGain = u.gain.value;
  let exposureScale = 1;
  let lightIntensity = sun.intensity;
  const rawSunColor = sun.color.clone();
  const paleSunColor = new THREE.Color(SANDSTORM_DEFAULTS.sunPale);
  let sandstormAmount = 0;

  function applySunState() {
    const dim = 1 - SANDSTORM_DEFAULTS.sunDim * sandstormAmount * sandstormAmount;
    sun.intensity = lightIntensity * exposureScale * dim;
    sun.color.copy(rawSunColor);
    if (sandstormAmount > 0) {
      sun.color.lerp(paleSunColor, sandstormAmount * SANDSTORM_DEFAULTS.sunPaleMix);
      u.sunColour.value.copy(sun.color);
    }
  }

  function setLight(toward, colour, intensity) {
    sunDir.copy(toward).normalize();
    uSun.value.copy(sunDir);
    rawSunColor.copy(colour);
    lightIntensity = intensity;
    applySunState();
  }

  /**
   * Twilight. While the moon is the light the sky is the night sky, lit from the moon; `amount` (0 to 1) adds the
   * sky as the sun at `toward` still lights it (a sun below the horizon fades out by itself), and `night` (0 to 1)
   * is how much of the night sky is there yet. `setTwilight(dir, 0, 1)` is no twilight, the default.
   */
  function setTwilight(toward, amount = 0, night = 1) {
    if (toward) u.twilightDir.value.copy(toward).normalize();
    u.twilight.value = Math.min(1, Math.max(0, amount));
    u.nightSky.value = Math.min(1, Math.max(0, night));
  }

  /** Scales the sun intensity (now and in every `setLight`) and `uniforms.gain` by `k`; never compounds. */
  function setExposureScale(k) {
    exposureScale = k;
    u.gain.value = baseGain * k;
    applySunState();
  }

  /**
   * Drives the 0..1 sandstorm atmospheric state (fog thickening & turning tan, sky losing blue,
   * sun dimmed and paled). Non-compounding across `daylight.apply()` / `setLight()` calls.
   */
  function setSandstorm(amount, { color = null, refreshEnv = false } = {}) {
    sandstormAmount = THREE.MathUtils.clamp(Number(amount) || 0, 0, 1);
    u.sandstorm.value = sandstormAmount;
    if (color != null) u.sandstormColor.value.set(color);
    applySunState();
    if (sandstormAmount === 0) u.sunColour.value.copy(rawSunColor);
    if (refreshEnv) environment(true);
  }

  /**
   * Switches to driving the game's `next` light (configured through the ledger). The sky's own sun
   * leaves the scene, so the frame never holds two suns. Returns the removed kit sun, or null.
   */
  function setSun(next) {
    if (!next || !next.isDirectionalLight) {
      throw new Error(`sky.setSun: expected a THREE.DirectionalLight, got ${String(next)}. Pass the game's DirectionalLight.`);
    }
    if (next === sun) return null;
    const removed = kitSun;
    configure(next, true);
    next.color.copy(sun.color);
    next.intensity = sun.intensity;
    sun = next;
    kitSun = null;
    if (removed) {
      scene.remove(removed, removed.target);
      if (removed.shadow) removed.shadow.dispose();
    }
    follow(followed, centred);
    return removed;
  }

  function dispose() {
    dome.geometry.dispose();
    dome.material.dispose();
    if (starfield) starfield.dispose();
    if (env) {
      if (env.target) env.target.dispose();
      if (env.material) env.material.dispose();
      env.pmrem.dispose();
    }
  }

  return {
    dome, starfield, get sun() { return sun; }, sunDir, sunUniform: uSun, follow, environment, setLight, setTwilight, setSun, dispose,
    setExposureScale, get exposureScale() { return exposureScale; },
    setSandstorm, get sandstorm() { return sandstormAmount; },
    setRadius, get radius() { return radius; },
    setModel(nextModel) { u.physicalMix.value = nextModel === 'physical' ? 1 : 0; },
    get model() { return u.physicalMix.value >= 0.5 ? 'physical' : 'stylized'; },
    uniforms: u, worldScale: WS, skyColour, fogColour, fogFactor, atmosphere: A, fog: quality.fog !== false,
  };
}

/** GPU-instanced airborne dust motes + low atmospheric haze cards driven by the sky's and context's live wind uniforms. */
export function createDust(scene, quality = {}, sky, { atmosphere = null, context: ctx = defaultContext, worldScale = 1 } = {}) {
  const A = atmosphere || (sky && sky.atmosphere) || ATMOSPHERE;
  const u = sky.uniforms;
  const dustScale = quality.dust ?? 1;
  const D = { ...A.dust, box: A.dust.box * worldScale, height: A.dust.height * worldScale, size: A.dust.size * worldScale }, count = Math.round(D.count * dustScale);
  const group = new THREE.Group();
  group.name = 'dust';

  // CPU-integrated wind drift (updated by `group.update(dt)` from `rig.update`) so live wind speed or
  // direction changes never jump particle positions; falls back to `D.drift * time` if `update` is never called.
  const baseSpeed = Math.hypot(D.drift[0], D.drift[2]) || 0.55;
  const liftSpeed = D.drift[1] ?? 0.05;
  const integratedDrift = uniform(new THREE.Vector3(0, 0, 0));
  const useIntegrated = uniform(0);
  const stormU = u.sandstorm || float(0);
  const stormColU = u.sandstormColor || u.haze;
  const windStrengthU = ctx && ctx.wind && ctx.wind.strength ? ctx.wind.strength : float(1);
  const windGustU = ctx && ctx.wind && ctx.wind.gust ? ctx.wind.gust : float(1);
  const activeWind = windStrengthU.mul(windGustU);

  if (count > 0) {
    const seeds = new Float32Array(count * 4);
    let s = D.seed >>> 0;
    const random = () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < count * 4; i++) seeds[i] = random();
    const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    // Additive drifting dust motes emit zero motion in scenePass velocity MRT (safe in non-MRT passes).
    material.userData.worldVelocity = 'zero';
    const seed = instancedBufferAttribute(new THREE.InstancedBufferAttribute(seeds, 4));
    const flow = mix(vec3(...D.drift).mul(time), integratedDrift, useIntegrated);
    const drift = flow.add(vec3(
      sin(time.mul(0.31).add(seed.w.mul(40))),
      sin(time.mul(0.23).add(seed.x.mul(40))),
      sin(time.mul(0.27).add(seed.y.mul(40))),
    ).mul(0.6));
    const cell = vec3(D.box, D.height, D.box);
    const local = fract(seed.xyz.add(drift.div(cell)).sub(cameraPosition.div(cell))).sub(0.5).mul(cell);
    const at = vec3(cameraPosition.x.add(local.x), local.y.add(D.height * 0.5).add(0.2), cameraPosition.z.add(local.z));
    material.positionNode = at;
    material.scaleNode = float(D.size).mul(seed.w.mul(1.6).add(0.5)).mul(float(1).add(stormU.mul(0.6)));
    const sunColour = mix(u.sunColour.mul(u.sunShown), stormColU, stormU.mul(0.65)).mul(u.air);
    const d = uv().sub(0.5).length();
    const near = smoothstep(0.6, 3.5, at.sub(cameraPosition).length());
    const edge = float(1).sub(smoothstep(D.box * 0.36, D.box * 0.5, local.xz.length()));
    const toward = max(dot(normalize(at.sub(cameraPosition)), sky.sunUniform), 0).pow(2).mul(0.85).add(0.15);
    const dustGain = activeWind.mul(0.45).add(0.55).min(2.2).mul(float(1).add(stormU.mul(1.4)));
    material.colorNode = vec4(sunColour.mul(D.brightness), smoothstep(0.5, 0.05, d).mul(near).mul(edge).mul(toward).mul(seed.w.mul(0.5).add(0.15)).mul(dustGain).clamp(0, 1));
    const motes = new THREE.Sprite(material);
    motes.count = count;
    motes.frustumCulled = false;
    motes.renderOrder = 20;
    group.add(motes);
  }

  const H = A.hazeCards, cards = Math.round(H.count * dustScale);
  if (cards > 0) {
    const geometry = new THREE.PlaneGeometry(H.size * worldScale, H.size * worldScale * 0.3);
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
    // Transparent haze cards emit zero motion in scenePass velocity MRT (safe in non-MRT passes).
    material.userData.worldVelocity = 'zero';
    const c = uv().sub(0.5);
    const soft = smoothstep(0.5, 0.0, abs(c.x)).mul(smoothstep(0.5, 0.1, abs(c.y)));
    const hazeScroll = integratedDrift.xz.mul(useIntegrated).mul(0.08 / worldScale);
    const n = mx_fractal_noise_float(vec3(positionWorld.xz.mul(0.08 / worldScale).sub(hazeScroll), time.mul(0.03)), 3, 2.0, 0.5).mul(0.5).add(0.5);
    const near = smoothstep(4 * worldScale, 16 * worldScale, positionWorld.sub(cameraPosition).length());
    const hazeCol = mix(u.haze.mul(1.25), stormColU.mul(1.1), stormU.mul(0.85)).mul(u.air);
    const hazeOpacity = soft.mul(n).mul(near).mul(H.opacity).mul(u.murk.add(stormU.mul(2.4))).clamp(0, 0.85);
    material.colorNode = vec4(hazeCol, hazeOpacity);
    const mesh = new THREE.InstancedMesh(geometry, material, cards);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(1, 1, 1);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const span = H.span ?? 190;
    const [ox, oz] = H.offset || [0, 0];
    for (let i = 0; i < cards; i++) {
      p.set(((rnd() - 0.5) * span + ox) * worldScale, (1.2 + rnd() * 3.5) * worldScale, ((rnd() - 0.5) * span + oz) * worldScale);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI);
      mesh.setMatrixAt(i, m.compose(p, q, s));
    }
    mesh.renderOrder = 19;
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  scene.add(group);
  group.drift = integratedDrift;
  group.update = (dt = 1 / 60) => {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    useIntegrated.value = 1;
    const toward = ctx && ctx.wind ? ctx.wind.toward.value : null;
    const wx = toward ? toward.x : WIND.toward[0];
    const wz = toward ? toward.y : WIND.toward[1];
    const str = ctx && ctx.wind ? ctx.wind.strength.value : 1;
    const gst = ctx && ctx.wind && ctx.wind.gust ? ctx.wind.gust.value : 1;
    const storm = u.sandstorm ? u.sandstorm.value : 0;
    const speed = baseSpeed * Math.max(0.05, str * gst) * (1 + storm * 2.5);
    integratedDrift.value.x += wx * speed * safeDt;
    integratedDrift.value.y += liftSpeed * (1 + storm * 0.8) * safeDt;
    integratedDrift.value.z += wz * speed * safeDt;
  };
  group.dispose = () => {
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    scene.remove(group);
  };
  return group;
}
