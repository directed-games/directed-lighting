// Artist workflow: built-in art-directed Look Themes, JSON serialization/validation,
// live zero-reload preset application, and URL share-link encoding (`?look=...`).
import { LIVE_GRADE_DEFAULTS } from './grading.js';
import { setWind } from './wind.js';
import { defaultContext } from './context.js';

export const LOOK_PRESET_VERSION = 1;

const VALID_WEATHERS = new Set(['haze', 'light', 'clear', 'blue']);
const VALID_GRADES = new Set(['day', 'dusk', 'night']);

/**
 * Curated art-directed Look Themes ready to apply live with zero shader reloads.
 */
export const LOOK_THEMES = {
  'desert-cinema': {
    version: 1,
    name: 'Desert Cinema',
    description: 'Warm amber highlights, teal shadows, sunlit dust haze, cinematic contrast.',
    hour: 16.4,
    weather: 'haze',
    wind: 1.15,
    fog: { scale: 1.35, noise: 0.45, volumetricIntensity: 1.15 },
    exposure: 1.04,
    bloomGain: 1.15,
    gradeIntensity: 0.95,
    gradeOverride: null,
    liveGrade: { temperature: 0.22, tint: 0.04, contrast: 1.12, saturation: 1.06, vibrance: 0.14, lift: -0.01, gamma: 0.96, gain: 1.06 },
  },
  'cyberpunk-wet': {
    version: 1,
    name: 'Cyberpunk Wet',
    description: 'Midnight magenta/cyan punch, boosted bloom, deep wet-street contrast.',
    hour: 0.4,
    weather: 'clear',
    wind: 0.75,
    fog: { scale: 1.15, noise: 0.55, volumetricIntensity: 1.25 },
    exposure: 1.08,
    bloomGain: 1.45,
    gradeIntensity: 1.0,
    gradeOverride: 'night',
    liveGrade: { temperature: -0.18, tint: 0.16, contrast: 1.18, saturation: 1.18, vibrance: 0.22, lift: -0.015, gamma: 0.95, gain: 1.1 },
  },
  'nordic-fog': {
    version: 1,
    name: 'Nordic Fog',
    description: 'Cool diffused mist, muted palette, dense drifting volumetric fog.',
    hour: 10.2,
    weather: 'light',
    wind: 0.85,
    fog: { scale: 2.35, noise: 0.65, volumetricIntensity: 1.55 },
    exposure: 0.96,
    bloomGain: 0.75,
    gradeIntensity: 0.75,
    gradeOverride: null,
    liveGrade: { temperature: -0.26, tint: -0.06, contrast: 1.02, saturation: 0.78, vibrance: -0.08, lift: 0.015, gamma: 1.02, gain: 0.96 },
  },
  'cathedral-chiaroscuro': {
    version: 1,
    name: 'Cathedral Chiaroscuro',
    description: 'Caravaggio light-and-shadow contrast with warm sun shafts and cool stone shadows.',
    hour: 15.8,
    weather: 'haze',
    wind: 0.65,
    fog: { scale: 1.4, noise: 0.4, volumetricIntensity: 1.45 },
    exposure: 1.02,
    bloomGain: 1.2,
    gradeIntensity: 0.9,
    gradeOverride: 'dusk',
    liveGrade: { temperature: 0.16, tint: -0.02, contrast: 1.24, saturation: 1.04, vibrance: 0.1, lift: -0.025, gamma: 0.94, gain: 1.12 },
  },
  'studio-neutral': {
    version: 1,
    name: 'Studio Neutral',
    description: 'Reference lookdev balance — neutral white balance, minimal fog, flat grade.',
    hour: 13.0,
    weather: 'clear',
    wind: 0.3,
    fog: { scale: 0.35, noise: 0.15, volumetricIntensity: 0.5 },
    exposure: 1.0,
    bloomGain: 0.7,
    gradeIntensity: 0.25,
    gradeOverride: 'day',
    liveGrade: {
      temperature: LIVE_GRADE_DEFAULTS.temperature,
      tint: LIVE_GRADE_DEFAULTS.tint,
      contrast: LIVE_GRADE_DEFAULTS.contrast,
      saturation: LIVE_GRADE_DEFAULTS.saturation,
      vibrance: LIVE_GRADE_DEFAULTS.vibrance,
      lift: LIVE_GRADE_DEFAULTS.lift,
      gamma: LIVE_GRADE_DEFAULTS.gamma,
      gain: LIVE_GRADE_DEFAULTS.gain,
    },
  },
  'bleach-bypass': {
    version: 1,
    name: 'Bleach Bypass',
    description: 'Silver-retention film look: high contrast, desaturated midtones, crisp highlights.',
    hour: 14.6,
    weather: 'haze',
    wind: 1.0,
    fog: { scale: 1.5, noise: 0.5, volumetricIntensity: 1.1 },
    exposure: 0.98,
    bloomGain: 0.85,
    gradeIntensity: 0.85,
    gradeOverride: null,
    liveGrade: { temperature: -0.08, tint: -0.04, contrast: 1.38, saturation: 0.52, vibrance: -0.2, lift: -0.02, gamma: 0.9, gain: 1.18 },
  },
  'golden-hour': {
    version: 1,
    name: 'Golden Hour',
    description: 'Low sunset sunbeams, rich amber atmosphere, soft glowing horizon.',
    hour: 17.65,
    weather: 'haze',
    wind: 0.95,
    fog: { scale: 1.6, noise: 0.45, volumetricIntensity: 1.35 },
    exposure: 1.08,
    bloomGain: 1.3,
    gradeIntensity: 1.0,
    gradeOverride: 'dusk',
    liveGrade: { temperature: 0.32, tint: 0.06, contrast: 1.1, saturation: 1.12, vibrance: 0.18, lift: 0.005, gamma: 1.0, gain: 1.08 },
  },
  'sunny-16-exterior': {
    version: 1,
    name: 'Sunny 16 Exterior',
    description: 'Crisp midday outdoor photographic reference with clear sky and clean neutral shadows.',
    hour: 12.8,
    weather: 'blue',
    wind: 0.55,
    fog: { scale: 0.65, noise: 0.2, volumetricIntensity: 0.65 },
    exposure: 0.98,
    bloomGain: 0.85,
    gradeIntensity: 0.65,
    gradeOverride: 'day',
    liveGrade: { temperature: 0.02, tint: 0, contrast: 1.06, saturation: 1.02, vibrance: 0.06, lift: 0, gamma: 1.0, gain: 1.02 },
  },
  'overcast-archviz': {
    version: 1,
    name: 'Overcast Archviz',
    description: 'Soft diffused skylight, low shadow contrast, balanced interior-exterior architectural read.',
    hour: 11.4,
    weather: 'light',
    wind: 0.4,
    fog: { scale: 1.25, noise: 0.3, volumetricIntensity: 0.9 },
    exposure: 1.05,
    bloomGain: 0.65,
    gradeIntensity: 0.45,
    gradeOverride: 'day',
    liveGrade: { temperature: -0.1, tint: -0.02, contrast: 0.96, saturation: 0.9, vibrance: 0.04, lift: 0.015, gamma: 1.04, gain: 0.98 },
  },
  'anime-cel-bright': {
    version: 1,
    name: 'Anime Cel Bright',
    description: 'High-key stylized game palette with crisp sky blues, luminous bloom, and vibrant saturation.',
    hour: 10.6,
    weather: 'blue',
    wind: 1.1,
    fog: { scale: 0.75, noise: 0.25, volumetricIntensity: 0.8 },
    exposure: 1.12,
    bloomGain: 1.35,
    gradeIntensity: 0.6,
    gradeOverride: 'day',
    liveGrade: {
      temperature: 0.08, tint: 0.04, contrast: 1.08, saturation: 1.26, vibrance: 0.34,
      lift: 0.02, gamma: 1.05, gain: 1.08, shadowsTint: '#c8dcff', highlightsTint: '#fff8e8',
    },
  },
  'noir-chiaroscuro': {
    version: 1,
    name: 'Noir Chiaroscuro',
    description: 'Monochrome silver-gelatin contrast with deep crushed blacks and crisp specular rims.',
    hour: 22.8,
    weather: 'clear',
    wind: 0.5,
    fog: { scale: 1.5, noise: 0.5, volumetricIntensity: 1.3 },
    exposure: 1.04,
    bloomGain: 1.05,
    gradeIntensity: 0.85,
    gradeOverride: 'night',
    liveGrade: {
      temperature: -0.06, tint: 0, contrast: 1.42, saturation: 0.08, vibrance: -0.4,
      lift: -0.03, gamma: 0.92, gain: 1.22, shadowsTint: '#d0d8e8', highlightsTint: '#ffffff',
    },
  },
  'bioluminescent-twilight': {
    version: 1,
    name: 'Bioluminescent Twilight',
    description: 'Stylized sci-fi/fantasy indigo dusk with teal shadows, magenta highlights, and lush fog.',
    hour: 19.6,
    weather: 'haze',
    wind: 0.8,
    fog: { scale: 1.85, noise: 0.6, volumetricIntensity: 1.5 },
    exposure: 1.08,
    bloomGain: 1.55,
    gradeIntensity: 0.95,
    gradeOverride: 'night',
    liveGrade: {
      temperature: -0.22, tint: 0.2, contrast: 1.14, saturation: 1.22, vibrance: 0.28,
      lift: 0.005, gamma: 1.0, gain: 1.1, shadowsTint: '#78d4e8', highlightsTint: '#ffcef2',
    },
  },
};

export const LOOK_THEME_IDS = Object.keys(LOOK_THEMES);

const round = (v, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Validates a Look Preset object against `schemas/look.schema.json` constraints.
 * Returns `{ valid: boolean, errors: string[] }`.
 */
export function validateLookPreset(preset) {
  const errors = [];
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) {
    return { valid: false, errors: ['Preset must be a plain object.'] };
  }
  if (preset.version !== LOOK_PRESET_VERSION) {
    errors.push(`version must be ${LOOK_PRESET_VERSION}.`);
  }
  const num = (val, label, min, max) => {
    if (val === undefined) return;
    if (typeof val !== 'number' || Number.isNaN(val) || val < min || val > max) {
      errors.push(`${label} must be a number in [${min}, ${max}].`);
    }
  };
  num(preset.hour, 'hour', 0, 24);
  num(preset.wind, 'wind', 0, 4);
  num(preset.windDirection, 'windDirection', 0, 360);
  num(preset.exposure, 'exposure', 0.1, 5);
  num(preset.bloomGain, 'bloomGain', 0, 5);
  num(preset.gradeIntensity, 'gradeIntensity', 0, 1);

  if (preset.weather !== undefined && !VALID_WEATHERS.has(preset.weather)) {
    errors.push(`weather must be one of: ${[...VALID_WEATHERS].join(', ')}.`);
  }
  if (preset.clouds !== undefined && typeof preset.clouds !== 'boolean') {
    errors.push('clouds must be a boolean.');
  }
  if (preset.gradeOverride !== undefined && preset.gradeOverride !== null && !VALID_GRADES.has(preset.gradeOverride)) {
    errors.push(`gradeOverride must be null or one of: ${[...VALID_GRADES].join(', ')}.`);
  }
  if (preset.fog !== undefined) {
    if (!preset.fog || typeof preset.fog !== 'object' || Array.isArray(preset.fog)) {
      errors.push('fog must be an object.');
    } else {
      num(preset.fog.scale, 'fog.scale', 0, 10);
      num(preset.fog.noise, 'fog.noise', 0, 1);
      num(preset.fog.volumetricIntensity, 'fog.volumetricIntensity', 0, 5);
    }
  }
  if (preset.liveGrade !== undefined) {
    if (!preset.liveGrade || typeof preset.liveGrade !== 'object' || Array.isArray(preset.liveGrade)) {
      errors.push('liveGrade must be an object.');
    } else {
      num(preset.liveGrade.temperature, 'liveGrade.temperature', -1, 1);
      num(preset.liveGrade.tint, 'liveGrade.tint', -1, 1);
      num(preset.liveGrade.contrast, 'liveGrade.contrast', 0.25, 2.5);
      num(preset.liveGrade.saturation, 'liveGrade.saturation', 0, 3);
      num(preset.liveGrade.vibrance, 'liveGrade.vibrance', -1, 1);
      num(preset.liveGrade.lift, 'liveGrade.lift', -0.5, 0.5);
      num(preset.liveGrade.gamma, 'liveGrade.gamma', 0.25, 2.5);
      num(preset.liveGrade.gain, 'liveGrade.gain', 0.25, 3);
      for (const ck of ['shadowsTint', 'highlightsTint']) {
        const cv = preset.liveGrade[ck];
        if (cv !== undefined && (typeof cv !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(cv))) {
          errors.push(`liveGrade.${ck} must be a 6-digit hex color string (e.g. "#ffffff").`);
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Serializes the live lighting, atmosphere, and coloration state into a portable Look Preset JSON object.
 */
export function serializeLook({
  name = 'Custom Look',
  description = '',
  daylight = null,
  weather = null,
  sky = null,
  post = null,
  context: ctx = defaultContext,
} = {}) {
  const lg = ctx.liveGrade;
  const preset = {
    version: LOOK_PRESET_VERSION,
    name,
    ...(description ? { description } : {}),
    hour: daylight ? round(daylight.hour, 2) : 14.3,
    weather: weather ? weather.name : 'haze',
    clouds: sky && sky.uniforms && sky.uniforms.clouds ? sky.uniforms.clouds.value > 0.5 : true,
    wind: round(ctx.wind.strength.value, 2),
    windDirection: round(((Math.atan2(ctx.wind.toward.value.y, ctx.wind.toward.value.x) * 180) / Math.PI + 360) % 360, 1),
    fog: {
      scale: sky && sky.uniforms && sky.uniforms.fogScale ? round(sky.uniforms.fogScale.value, 2) : 1,
      noise: sky && sky.uniforms && sky.uniforms.fogNoise ? round(sky.uniforms.fogNoise.value, 2) : 0.45,
      volumetricIntensity: post && post.volumetricFog && post.volumetricFog.intensity
        ? round(post.volumetricFog.intensity.value, 2)
        : 1,
    },
    exposure: daylight ? round(daylight.exposure, 2) : 1,
    bloomGain: round(ctx.hourly.bloomGain.value, 2),
    gradeIntensity: post && post.gradeAmount ? round(post.gradeAmount.value, 2) : 1,
    gradeOverride: daylight ? (daylight.gradeOverride || null) : null,
    liveGrade: lg ? {
      temperature: round(lg.temperature.value, 3),
      tint: round(lg.tint.value, 3),
      contrast: round(lg.contrast.value, 3),
      saturation: round(lg.saturation.value, 3),
      vibrance: round(lg.vibrance.value, 3),
      lift: round(lg.lift.value, 4),
      gamma: round(lg.gamma.value, 3),
      gain: round(lg.gain.value, 3),
      ...(lg.shadowsTint && lg.shadowsTint.value ? { shadowsTint: `#${lg.shadowsTint.value.getHexString()}` } : {}),
      ...(lg.highlightsTint && lg.highlightsTint.value ? { highlightsTint: `#${lg.highlightsTint.value.getHexString()}` } : {}),
    } : { ...LIVE_GRADE_DEFAULTS },
  };
  return preset;
}

/**
 * Applies a Look Preset (either a theme ID string from `LOOK_THEMES` or a preset JSON object)
 * live with zero reload. Throws if validation fails.
 */
export function applyLookPreset(presetOrId, {
  daylight = null,
  weather = null,
  sky = null,
  post = null,
  onWindChange = null,
  context: ctx = defaultContext,
} = {}) {
  const preset = typeof presetOrId === 'string' ? LOOK_THEMES[presetOrId] : presetOrId;
  if (!preset) throw new Error(`Unknown look preset: ${presetOrId}`);
  const check = validateLookPreset(preset);
  if (!check.valid) throw new Error(`Invalid look preset: ${check.errors.join(' ')}`);

  if (daylight) {
    if (preset.hour !== undefined) daylight.setHour(preset.hour);
    if (preset.exposure !== undefined) daylight.setExposure(preset.exposure);
    if (preset.gradeOverride !== undefined && daylight.setGradeOverride) {
      daylight.setGradeOverride(preset.gradeOverride);
    }
  }
  if (weather && preset.weather !== undefined && (!weather.kinds || weather.kinds.includes(preset.weather))) {
    weather.set(preset.weather);
  }
  if (sky && sky.uniforms && sky.uniforms.clouds && preset.clouds !== undefined) {
    sky.uniforms.clouds.value = preset.clouds ? 1 : 0;
  }
  if (preset.wind !== undefined) {
    if (onWindChange) onWindChange(preset.wind);
    else setWind({ strength: preset.wind, context: ctx });
  }
  if (preset.windDirection !== undefined) {
    const rad = (preset.windDirection * Math.PI) / 180;
    setWind({ toward: [Math.cos(rad), Math.sin(rad)], context: ctx });
  }
  if (preset.fog) {
    if (sky && sky.uniforms) {
      if (preset.fog.scale !== undefined && sky.uniforms.fogScale) sky.uniforms.fogScale.value = preset.fog.scale;
      if (preset.fog.noise !== undefined && sky.uniforms.fogNoise) sky.uniforms.fogNoise.value = preset.fog.noise;
    }
    if (post && post.volumetricFog && post.volumetricFog.intensity && preset.fog.volumetricIntensity !== undefined) {
      post.volumetricFog.intensity.value = preset.fog.volumetricIntensity;
    }
  }
  if (preset.bloomGain !== undefined) {
    ctx.hourly.bloomGain.value = preset.bloomGain;
  }
  if (post && post.gradeAmount && preset.gradeIntensity !== undefined) {
    post.gradeAmount.value = preset.gradeIntensity;
  }
  if (preset.liveGrade && ctx.liveGrade) {
    for (const [key, val] of Object.entries(preset.liveGrade)) {
      const slot = ctx.liveGrade[key];
      if (!slot) continue;
      if (slot.value && slot.value.isColor) {
        slot.value.set(val);
      } else if (typeof val === 'number' && !Number.isNaN(val)) {
        slot.value = val;
      }
    }
  }
  return preset;
}

/** Encodes a Look Preset into a compact URL-safe base64 string suitable for `?look=...`. */
export function encodeLookToParam(preset) {
  const json = JSON.stringify(preset);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(json, 'utf8').toString('base64url');
  }
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes a `?look=...` URL parameter back into a validated Look Preset (or null if invalid). */
export function decodeLookFromParam(param) {
  if (!param || typeof param !== 'string') return null;
  if (LOOK_THEMES[param]) return LOOK_THEMES[param];
  try {
    let json;
    if (typeof Buffer !== 'undefined') {
      json = Buffer.from(param, 'base64url').toString('utf8');
    } else {
      const b64 = param.replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
      const bin = atob(b64 + pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      json = new TextDecoder().decode(bytes);
    }
    const parsed = JSON.parse(json);
    const check = validateLookPreset(parsed);
    return check.valid ? parsed : null;
  } catch {
    return null;
  }
}
