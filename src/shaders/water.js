// Physical refraction & transmission shaders for water and architectural/optical glass:
// - `createWaterMaterial`: animated dual-wave procedural normals, physical transmission & absorption,
//   procedural caustics shimmer, Fresnel grazing reflections, and optional MRT planar reflection hook.
// - `createGlassMaterial`: physical transmissive glass with configurable IOR, roughness, tint, and dispersion/thickness.
import * as THREE from 'three/webgpu';
import {
  vec2, vec3, vec4, float, mix, smoothstep, positionWorld, cameraPosition, normalView, time,
  mx_fractal_noise_float, mx_worley_noise_float, dFdx, dFdy, cross, dot, normalize,
} from 'three/tsl';
import { bumpOn } from './surface.js';
import { groundReflect } from '../reflect.js';
import { defaultContext } from '../context.js';

export const WATER_DEFAULTS = {
  shallowColor: '#4da8a6',
  deepColor: '#0c3547',
  attenuationColor: '#1b6d75',
  attenuationDistance: 4.5,
  ior: 1.333,
  roughness: 0.06,
  transmission: 0.92,
  thickness: 1.2,
  waveScale: 0.65,
  waveSpeed: 0.45,
  waveHeight: 0.025,
  causticsStrength: 0.25,
  causticsScale: 1.4,
};

/**
 * Physical WebGPU water material with dual-layered animated ripples, surface-gradient normals,
 * Beer-Lambert absorption, procedural Voronoi caustics tint, and optional planar reflection MRT.
 */
export function createWaterMaterial({
  name = 'physical-water',
  env = null,
  lightSets = {},
  planarReflect = false,
  config = WATER_DEFAULTS,
  context: ctx = defaultContext,
} = {}) {
  const W = { ...WATER_DEFAULTS, ...config };
  const material = new THREE.MeshPhysicalNodeMaterial({
    name,
    transmission: W.transmission,
    ior: W.ior,
    thickness: W.thickness,
    roughness: W.roughness,
    metalness: 0,
    attenuationColor: new THREE.Color(W.attenuationColor),
    attenuationDistance: W.attenuationDistance,
    transparent: false,
  });

  const p = positionWorld.xz;
  const w1 = mx_fractal_noise_float(vec3(p.mul(W.waveScale).add(vec2(time.mul(W.waveSpeed), time.mul(W.waveSpeed * 0.6))), time.mul(0.25)), 3, 2.0, 0.5);
  const w2 = mx_fractal_noise_float(vec3(p.mul(W.waveScale * 1.9).sub(vec2(time.mul(W.waveSpeed * 0.7), time.mul(W.waveSpeed * 1.1))), time.mul(0.32)), 2, 2.0, 0.5);
  const height = w1.mul(0.6).add(w2.mul(0.4)).mul(W.waveHeight);

  // Subtle Voronoi caustics highlight
  const c1 = mx_worley_noise_float(vec3(p.mul(W.causticsScale).add(vec2(time.mul(0.3), time.mul(0.2))), time.mul(0.2)));
  const caustic = smoothstep(0.55, 0.92, c1).mul(W.causticsStrength);

  const viewDir = normalize(cameraPosition.sub(positionWorld));
  const fresnel = float(1).sub(viewDir.y.clamp(0, 1)).pow(4);
  const shallow = new THREE.Color(W.shallowColor);
  const deep = new THREE.Color(W.deepColor);
  const baseCol = mix(vec3(shallow.r, shallow.g, shallow.b), vec3(deep.r, deep.g, deep.b), fresnel.mul(0.65).add(0.25));

  material.colorNode = vec4(baseCol.add(vec3(0.7, 0.95, 1.0).mul(caustic)), 1);
  material.normalNode = bumpOn(normalView, height);
  if (env) material.envMap = env;
  if (lightSets.dynamic) material.lightsNode = lightSets.dynamic;
  if (planarReflect) {
    material.userData.reflect = groundReflect({ pool: float(1), wet: float(0), relief: vec4(0.5, height.mul(8).add(0.5), 1, 1), context: ctx });
  }
  material.userData.directedLighting = { kitMaterial: true };
  material.userData.trace = {
    color: shallow,
    roughness: W.roughness,
    metalness: 0,
    lost: 'animated wave normals and transmission',
  };
  return material;
}

/**
 * Physical transmissive optical/architectural glass material (`MeshPhysicalNodeMaterial`).
 */
export function createGlassMaterial({
  name = 'physical-glass',
  colour = '#eef7fa',
  attenuationColor = '#c8e4ec',
  attenuationDistance = 6,
  ior = 1.52,
  roughness = 0.04,
  transmission = 0.96,
  thickness = 0.35,
  dispersion = 0.15,
  env = null,
  lightSets = {},
} = {}) {
  const material = new THREE.MeshPhysicalNodeMaterial({
    name,
    color: new THREE.Color(colour),
    transmission,
    ior,
    thickness,
    roughness,
    metalness: 0,
    dispersion,
    attenuationColor: new THREE.Color(attenuationColor),
    attenuationDistance,
  });
  if (env) material.envMap = env;
  if (lightSets.dynamic) material.lightsNode = lightSets.dynamic;
  material.userData.directedLighting = { kitMaterial: true };
  material.userData.trace = {
    color: new THREE.Color(colour),
    roughness,
    metalness: 0,
    lost: 'transmission refraction',
  };
  return material;
}
