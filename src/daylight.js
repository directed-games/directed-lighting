// Keyframed 24-hour day/night cycle driving the sky, sun/moon directional light, fog, exposure,
// baked lightmap/glowmap scaling, tinted LightProbeGrids, hourly 3D LUT grades, and bloom.
import * as THREE from 'three/webgpu';
import { ATMOSPHERE, DEFAULT_LIGHT, sunlightAtElevation } from './sky.js';
import { POST, GRADE_NAMES } from './post.js';
import { setProbeTint } from './probeTint.js';
import { defaultContext } from './context.js';

export const DAY = {
  minutes: 48,
  bakedHour: 14.3,
  sunrise: 6,
  sunset: 18,
  envEvery: 4,
  // The sky stays lit by the sun for a while after it sets and before it rises (see apply). false: the sky
  // changes with the light, at once.
  twilight: true,
  bakedSunFade: [0.97, 0.995],
  keys: [
    { hour: 0, sun: ['#ffc796', 0], moon: ['#e3b48c', 0.8], sky: ['#06050a', '#2a1b1d', '#140f0c'], glow: 0, haze: '#2a1e1f', fog: 0.0026, light: [0.17, 0.125, 0.095], lamps: 1.25, clouds: 0.14, stars: 1, exposure: 1.5, neon: 0.45, wet: 1, grade: 'night', bloom: 1.3 },
    { hour: 4.8, sun: ['#ffc796', 0], moon: ['#d8ae8e', 0.7], sky: ['#0c0a12', '#3a2a2e', '#1c1814'], glow: 0, haze: '#33282b', fog: 0.003, light: [0.15, 0.115, 0.1], lamps: 1.25, clouds: 0.18, stars: 1, exposure: 1.5, neon: 0.5, wet: 0.8, grade: 'night', bloom: 1.3 },
    { hour: 6.0, sun: ['#ff9e70', 0.6], moon: ['#9fb6e8', 0], sky: ['#5c5a82', '#f0a284', '#5a4434'], glow: 1.8, haze: '#c08c80', fog: 0.0042, light: [0.32, 0.28, 0.3], lamps: 0.9, clouds: 0.6, stars: 0, exposure: 1.25, grade: 'dusk', bloom: 1.15 },
    { hour: 8.0, sun: ['#ffd2a6', 4.0], moon: ['#9fb6e8', 0], sky: ['#b89e94', '#f8d2ae', '#b48a64'], glow: 1.3, haze: '#e4ae88', fog: 0.0036, light: [0.86, 0.84, 0.82], lamps: 0.55, clouds: 1, stars: 0, exposure: 1.04 },
    { hour: 12.0, sun: ['#ffd7ae', 5.4], moon: ['#9fb6e8', 0], sky: ['#c6a096', '#f8d0aa', '#b48a64'], glow: 1.2, haze: '#e6ac82', fog: 0.0032, light: [1.04, 1.03, 1.02], lamps: 0.7, clouds: 1, stars: 0, exposure: 1.0 },
    { hour: 14.3, sun: ['#ffc796', 5.0], moon: ['#9fb6e8', 0], sky: ['#c29a8e', '#f6cba4', '#b48a64'], glow: 1.4, haze: ATMOSPHERE.haze, fog: ATMOSPHERE.density, light: [1, 1, 1], lamps: 1, clouds: 1, stars: 0, exposure: 1.0 },
    { hour: 16.6, sun: ['#ffb27a', 4.4], moon: ['#9fb6e8', 0], sky: ['#ba8e8a', '#ffbe90', '#a87c5c'], glow: 1.7, haze: '#eaa072', fog: 0.0042, light: [0.88, 0.76, 0.66], lamps: 1, clouds: 1, stars: 0, exposure: 1.03 },
    { hour: 17.7, sun: ['#ff7f4c', 1.8], moon: ['#9fb6e8', 0], sky: ['#7c6282', '#ff9668', '#6a4a3a'], glow: 2.3, haze: '#c87c6a', fog: 0.005, light: [0.48, 0.38, 0.38], lamps: 1.1, clouds: 0.85, stars: 0, exposure: 1.18, grade: 'dusk', bloom: 1.15 },
    { hour: 18.4, sun: ['#ff6a40', 0], moon: ['#9fb6e8', 0.05], sky: ['#2e2c4e', '#a25c66', '#2a2018'], glow: 0.8, haze: '#5c4a62', fog: 0.0042, light: [0.16, 0.14, 0.19], lamps: 1.25, clouds: 0.45, stars: 0.3, exposure: 1.45, neon: 0.65, wet: 0.4, grade: 'dusk', bloom: 1.15 },
    { hour: 19.6, sun: ['#ffc796', 0], moon: ['#e3b48c', 0.8], sky: ['#06050a', '#2a1b1d', '#140f0c'], glow: 0, haze: '#2a1e1f', fog: 0.0026, light: [0.17, 0.125, 0.095], lamps: 1.25, clouds: 0.14, stars: 1, exposure: 1.5, neon: 0.45, wet: 1, grade: 'night', bloom: 1.3 },
    { hour: 24, sun: ['#ffc796', 0], moon: ['#e3b48c', 0.8], sky: ['#06050a', '#2a1b1d', '#140f0c'], glow: 0, haze: '#2a1e1f', fog: 0.0026, light: [0.17, 0.125, 0.095], lamps: 1.25, clouds: 0.14, stars: 1, exposure: 1.5, neon: 0.45, wet: 1, grade: 'night', bloom: 1.3 },
  ],
};

const EAST = new THREE.Vector3(1, 0, 0), UP = new THREE.Vector3(0, 1, 0), SOUTH = new THREE.Vector3(0, 0, 1);

/** Unit direction toward the sun at `hour` along a tilted east-to-west arc. */
export function sunAt(hour, tilt, out = new THREE.Vector3(), config = DAY) {
  const a = ((hour - config.sunrise) / (config.sunset - config.sunrise)) * Math.PI;
  const lift = UP.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(SOUTH, Math.sin(tilt));
  return out.copy(EAST).multiplyScalar(Math.cos(a)).addScaledVector(lift, Math.sin(a)).normalize();
}

/** Computes the arc's southward tilt so the sun passes through `toward`. */
export function tiltFor(toward) {
  const d = new THREE.Vector3(...toward).normalize();
  return Math.atan2(d.z, d.y);
}

/** Returns the two bracketing keys around `hour` and their smoothstepped blend factor `t`. */
export function keysAt(hour, keys = DAY.keys) {
  const h = ((hour % 24) + 24) % 24;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (h >= a.hour && h <= b.hour) {
      const t = (h - a.hour) / Math.max(1e-6, b.hour - a.hour);
      return [a, b, t * t * (3 - 2 * t)];
    }
  }
  return [keys[0], keys[0], 0];
}

export function createDaylight({
  sky,
  renderer,
  probes = [],
  sunToward = DEFAULT_LIGHT.sun.toward,
  sunIntensity = DEFAULT_LIGHT.sun.intensity,
  sunModel: initialSunModel = 'keys',
  physicalSun = null,
  hour: initialHour = null,
  minutes: initialMinutes = null,
  query = null,
  still = false,
  config: configOverrides = null,
  bloomStrength = POST.bloom.strength,
  gradeNames = GRADE_NAMES,
  context: ctx = defaultContext,
  exposureTarget = renderer,
} = {}) {
  const D = configOverrides ? { ...DAY, ...configOverrides } : DAY;
  let sunModel = initialSunModel === 'physical' || initialSunModel === 'auto' ? initialSunModel : 'keys';
  const usePhysicalSun = () => sunModel === 'physical' || (sunModel === 'auto' && sky && sky.model === 'physical');
  let tilt = tiltFor(sunToward);
  const baked = new THREE.Vector3(...sunToward).normalize();
  const M = (sky && sky.atmosphere && sky.atmosphere.moons && sky.atmosphere.moons[0]) || ATMOSPHERE.moons[0];
  const ma = THREE.MathUtils.degToRad(M.azimuth), me = THREE.MathUtils.degToRad(M.elevation);
  const moon = new THREE.Vector3(Math.sin(ma) * Math.cos(me), Math.sin(me), -Math.cos(ma) * Math.cos(me)).normalize();

  const fixed = still || (query && query.has('shot') && !query.has('time'));
  let hour = initialHour != null
    ? initialHour
    : (query && query.has('time') ? +query.get('time') : D.bakedHour);
  const minutes = initialMinutes != null
    ? initialMinutes
    : (query && query.has('day') ? +query.get('day') : D.minutes);
  let rate = fixed || !(minutes > 0) ? 0 : 24 / (minutes * 60);

  // Exposure goes to `exposureTarget` (the renderer unless the rig keeps a private one for post: 'none').
  const baseExposure = exposureTarget.toneMappingExposure;
  const bakedSunBase = ctx.surface.sunVisible.value;
  let exposureGain = 1;
  let adaptation = 1;
  let gradeOverride = null;
  const c1 = new THREE.Color(), c2 = new THREE.Color(), dir = new THREE.Vector3();
  let sinceEnv = 0, lastEnvHour = null;

  const mixColour = (a, b, t, target) => target.set(a).lerp(c2.set(b), t);
  const mixNum = (a, b, t) => a + (b - a) * t;

  let hourExposure = 1;
  // Always derived from the captured base, so calling this every frame never compounds.
  function applyExposure() {
    exposureTarget.toneMappingExposure = baseExposure * hourExposure * exposureGain * adaptation;
  }

  function apply() {
    const [a, b, t] = keysAt(hour, D.keys);
    const u = sky.uniforms;
    mixColour(a.sky[0], b.sky[0], t, u.top.value);
    mixColour(a.sky[1], b.sky[1], t, u.horizon.value);
    mixColour(a.sky[2], b.sky[2], t, u.ground.value);
    mixColour(a.haze, b.haze, t, u.haze.value);
    u.glow.value = mixNum(a.glow, b.glow, t);
    u.density.value = mixNum(a.fog, b.fog, t) / (sky.worldScale || 1);
    u.cloudLight.value = mixNum(a.clouds, b.clouds, t);
    u.stars.value = mixNum(a.stars, b.stars, t);
    u.spin.value = (hour / 24) * Math.PI * 2;

    const sunVec = sunAt(hour, tilt, dir, D);
    const up = sunVec.y > 0;
    let sunLit = false;
    if (usePhysicalSun()) {
      const elevationDeg = Math.asin(THREE.MathUtils.clamp(sunVec.y, -1, 1)) * (180 / Math.PI);
      const { normalized } = sunlightAtElevation(Math.max(0, elevationDeg), { color: c1, ...(physicalSun || {}) });
      u.sunColour.value.copy(c1);
      if (up) {
        const horizonFade = THREE.MathUtils.smoothstep(elevationDeg, 0, 2.0);
        const sunStrength = normalized * sunIntensity * horizonFade;
        sky.setLight(dir, c1, sunStrength);
        u.sunShown.value = 1;
        sunLit = true;
      } else {
        const moonFloor = physicalSun && physicalSun.moonFloor != null ? physicalSun.moonFloor : 0.25;
        const moonStrength = Math.max(mixNum(a.moon[1], b.moon[1], t), moonFloor);
        sky.setLight(moon, mixColour(a.moon[0], b.moon[0], t, c1), moonStrength);
        u.sunShown.value = 0;
      }
    } else {
      const sunStrength = mixNum(a.sun[1], b.sun[1], t);
      mixColour(a.sun[0], b.sun[0], t, u.sunColour.value);
      if (up && sunStrength > 0) {
        sky.setLight(dir, mixColour(a.sun[0], b.sun[0], t, c1), sunStrength);
        u.sunShown.value = 1;
        sunLit = true;
      } else {
        sky.setLight(moon, mixColour(a.moon[0], b.moon[0], t, c1), mixNum(a.moon[1], b.moon[1], t));
        u.sunShown.value = up ? 1 : 0;
      }
    }

    // Twilight. The one light moves from the sun to the moon as the sun crosses the horizon, and the sky used to
    // go with it: a sunset sky one frame, the night sky the next. The sky now keeps the sun as its light until it
    // is well below the horizon (the atmosphere fades it out by itself), and the night sky comes up meanwhile.
    // `d` is the sine of how far below the horizon the sun is.
    // Whatever else the sun lights through `sunShown` (its disc, god rays, the fog's glow toward it) would go
    // out in that same frame, so over the last two degrees above the horizon `sunShown` falls to 0 and the
    // twilight term, lit from the same place, makes up the sky's share: the sky does not change, the rest fades.
    if (sky.setTwilight) {
      const d = -sunVec.y;
      if (D.twilight === false) sky.setTwilight(sunVec, 0, 1);
      else if (sunLit) {
        const shown = THREE.MathUtils.smoothstep(sunVec.y, 0, 0.035);
        u.sunShown.value = shown;
        sky.setTwilight(sunVec, 0.85 * (1 - shown), 1);
      } else if (!up) sky.setTwilight(sunVec, 1 - THREE.MathUtils.smoothstep(d, 0.08, 0.16), THREE.MathUtils.smoothstep(d, 0, 0.1));
      else sky.setTwilight(sunVec, 0, 1);
    }

    ctx.sun.dir.value.copy(sky.sunDir);
    ctx.sun.colour.value.copy(sky.sun.color);
    ctx.sun.strength.value = sky.sun.intensity / Math.max(1e-4, sunIntensity);

    const L = a.light.map((v, i) => mixNum(v, b.light[i], t));
    ctx.bakedLight.light.value.setRGB(L[0], L[1], L[2]);
    ctx.bakedLight.lamps.value = mixNum(a.lamps, b.lamps, t);
    ctx.surface.neon.value = mixNum(a.neon ?? 1, b.neon ?? 1, t);
    ctx.surface.wet.value = mixNum(a.wet ?? 0, b.wet ?? 0, t);

    const level = L[0] * 0.2126 + L[1] * 0.7152 + L[2] * 0.0722;
    for (const grid of probes || []) grid.intensity = level;
    setProbeTint(L, level, { context: ctx });
    u.air.value = level;

    hourExposure = mixNum(a.exposure, b.exposure, t);
    applyExposure();
    const align = up ? THREE.MathUtils.smoothstep(dir.dot(baked), ...D.bakedSunFade) : 0;
    ctx.surface.sunVisible.value = bakedSunBase * align;

    gradeNames.forEach((name, i) => {
      if (i < 3) {
        const w = gradeOverride
          ? (gradeOverride === name ? 1 : 0)
          : (((a.grade ?? 'day') === name ? 1 - t : 0) + ((b.grade ?? 'day') === name ? t : 0));
        ctx.hourly.grades.value.setComponent(i, w);
      }
    });
    ctx.hourly.bloom.value = bloomStrength * mixNum(a.bloom ?? 1, b.bloom ?? 1, t);
  }

  apply();
  return {
    get hour() { return hour; },
    get tilt() { return tilt; },
    setHour(h, { refreshEnv = true } = {}) {
      hour = ((h % 24) + 24) % 24;
      apply();
      if (refreshEnv) sky.environment(true);
      lastEnvHour = hour;
    },
    setTilt(rad, { refreshEnv = false } = {}) {
      tilt = Math.max(-1.25, Math.min(1.25, rad));
      apply();
      if (refreshEnv) sky.environment(true);
    },
    setRate(minutesPerDay) { rate = minutesPerDay > 0 ? 24 / (minutesPerDay * 60) : 0; },
    setExposure(gain) { exposureGain = gain; apply(); },
    get exposure() { return exposureGain; },
    /** Eye-adaptation gain (e.g. from `createAutoExposure`), multiplied with the hour and manual gains. Safe to call every frame. */
    setAdaptation(gain) { adaptation = gain; applyExposure(); },
    get adaptation() { return adaptation; },
    setGradeOverride(name) { gradeOverride = name && gradeNames.includes(name) ? name : null; apply(); },
    get gradeOverride() { return gradeOverride; },
    setSunModel(mode) { sunModel = mode === 'physical' || mode === 'auto' ? mode : 'keys'; apply(); },
    get sunModel() { return sunModel; },
    apply,
    update(dt) {
      if (!rate) return;
      hour = (hour + dt * rate) % 24;
      apply();
      sinceEnv += dt;
      if (sinceEnv >= D.envEvery && lastEnvHour !== hour) {
        sinceEnv = 0;
        lastEnvHour = hour;
        sky.environment(true);
      }
    },
  };
}
