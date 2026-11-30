// Art-style malleable stylized / cel-toon / painterly PBR shading material in WebGPU TSL.
// Integrates cleanly with directed-lighting's `ctx.sun` and supports stepped cel ramps,
// soft painterly wrap diffuse, cool/warm shadow tinting, crisp or soft specular bands,
// and view-dependent Fresnel rim lighting.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, vec3, vec4, float, mix, smoothstep, clamp, max, dot, normalize, pow, floor,
  normalWorld, positionWorld, cameraPosition, texture, uv,
} from 'three/tsl';
import { defaultContext } from '../context.js';

export const STYLIZED_DEFAULTS = {
  color: '#e8d8c8',
  shadowTint: '#3a4668',
  highlightTint: '#fff4e0',
  bands: 3, // 0 = continuous painterly wrap; >=2 = stepped cel/toon bands
  rampSmoothness: 0.08,
  wrap: 0.25, // diffuse wrap (0 = Lambert, 0.3–0.5 = soft painterly)
  rimColor: '#9ad8ff',
  rimPower: 3.2,
  rimStrength: 0.45,
  rimSunMask: 0.6, // 0 = omnidirectional rim, 1 = sunlit silhouette rim only
  specularStrength: 0.35,
  specularGloss: 24,
  specularThreshold: 0.45, // >0 sharpens specular into a stylized anime/cel glint
  roughness: 0.72,
  metalness: 0.0,
};

/**
 * Creates an art-directable stylized PBR / cel / painterly `MeshStandardNodeMaterial` that responds
 * live to the rig's `ctx.sun` direction & colour while preserving full shadow reception, fog, and post grading.
 */
export function createStylizedMaterial({
  name = 'stylized-surface',
  map = null,
  normalMap = null,
  color = STYLIZED_DEFAULTS.color,
  shadowTint = STYLIZED_DEFAULTS.shadowTint,
  highlightTint = STYLIZED_DEFAULTS.highlightTint,
  bands = STYLIZED_DEFAULTS.bands,
  rampSmoothness = STYLIZED_DEFAULTS.rampSmoothness,
  wrap = STYLIZED_DEFAULTS.wrap,
  rimColor = STYLIZED_DEFAULTS.rimColor,
  rimPower = STYLIZED_DEFAULTS.rimPower,
  rimStrength = STYLIZED_DEFAULTS.rimStrength,
  rimSunMask = STYLIZED_DEFAULTS.rimSunMask,
  specularStrength = STYLIZED_DEFAULTS.specularStrength,
  specularGloss = STYLIZED_DEFAULTS.specularGloss,
  specularThreshold = STYLIZED_DEFAULTS.specularThreshold,
  roughness = STYLIZED_DEFAULTS.roughness,
  metalness = STYLIZED_DEFAULTS.metalness,
  context: ctx = defaultContext,
} = {}) {
  const u = {
    color: uniform(new THREE.Color(color)),
    shadowTint: uniform(new THREE.Color(shadowTint)),
    highlightTint: uniform(new THREE.Color(highlightTint)),
    bands: uniform(bands),
    rampSmoothness: uniform(rampSmoothness),
    wrap: uniform(wrap),
    rimColor: uniform(new THREE.Color(rimColor)),
    rimPower: uniform(rimPower),
    rimStrength: uniform(rimStrength),
    rimSunMask: uniform(rimSunMask),
    specularStrength: uniform(specularStrength),
    specularGloss: uniform(specularGloss),
    specularThreshold: uniform(specularThreshold),
  };

  const material = new THREE.MeshStandardNodeMaterial({
    name,
    roughness,
    metalness,
    ...(normalMap ? { normalMap } : {}),
  });

  const baseAlbedo = map ? texture(map, uv()).rgb.mul(u.color) : u.color;

  // Stylized diffuse ramp + shadow/highlight chroma shift driven by live `ctx.sun`
  const stylizedColor = Fn(() => {
    const N = normalWorld.normalize();
    const L = ctx.sun.dir.normalize();
    const rawNdotL = dot(N, L);
    const wrapped = clamp(rawNdotL.add(u.wrap).div(float(1).add(u.wrap).max(0.01)), 0, 1);

    // Optional stepped cel-shading with anti-aliased transition band
    const bandCount = u.bands.max(1);
    const scaled = wrapped.mul(bandCount);
    const idx = floor(scaled);
    const frac = scaled.sub(idx);
    const softEdge = smoothstep(float(0.5).sub(u.rampSmoothness), float(0.5).add(u.rampSmoothness), frac);
    const stepped = idx.add(softEdge).div(bandCount).clamp(0, 1);
    const ramp = mix(wrapped, stepped, smoothstep(1.5, 2.0, u.bands));

    const tone = mix(u.shadowTint, u.highlightTint, ramp);
    return baseAlbedo.mul(tone);
  })();

  // View-dependent stylized Fresnel rim + optional crisp cel specular glint
  const stylizedEmissive = Fn(() => {
    const N = normalWorld.normalize();
    const V = cameraPosition.sub(positionWorld).normalize();
    const L = ctx.sun.dir.normalize();

    const fresnel = pow(float(1).sub(dot(N, V).max(0)), u.rimPower.max(0.5));
    const sunAlign = mix(float(1), smoothstep(-0.15, 0.45, dot(N, L)), u.rimSunMask);
    const rim = u.rimColor.mul(fresnel).mul(sunAlign).mul(u.rimStrength);

    const H = normalize(L.add(V));
    const specRaw = pow(dot(N, H).max(0), u.specularGloss.max(1));
    const specEdge = smoothstep(u.specularThreshold, u.specularThreshold.add(0.08), specRaw);
    const spec = mix(specRaw, specEdge, smoothstep(0.01, 0.05, u.specularThreshold));
    const glint = ctx.sun.colour.mul(spec).mul(u.specularStrength).mul(ctx.sun.strength.min(1.5));

    return rim.add(glint);
  })();

  material.colorNode = vec4(stylizedColor, 1);
  material.emissiveNode = stylizedEmissive;
  material.userData.stylizedUniforms = u;
  material.userData.directedLighting = { ...(material.userData.directedLighting || {}), kitMaterial: true, stylized: true };
  return material;
}
