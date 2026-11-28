// Subsurface Scattering (SSS) approximation material for skin, wax, marble, jade, and backlit cloth:
// combines standard PBR shading with view-dependent back-scatter translucency and wrapped terminator glow
// driven by `context.sun` so organic/translucent materials glow realistically through thin edges.
import * as THREE from 'three/webgpu';
import { vec3, vec4, float, max, dot, normalize, pow, positionWorld, normalWorld, cameraPosition } from 'three/tsl';
import { defaultContext } from '../context.js';

export const SUBSURFACE_DEFAULTS = {
  colour: '#e6cfc0',
  scatterColor: '#e85d38',
  roughness: 0.42,
  sheen: 0.25,
  sheenRoughness: 0.6,
  distortion: 0.35, // normal distortion of back-scattered light vector
  power: 3.0, // sharpness of back-scatter lobe
  scale: 0.85, // overall subsurface glow intensity
  wrap: 0.45, // soft terminator wrap
  ambient: 0.12, // subtle internal ambient scatter
};

/**
 * Creates a physical subsurface-scattering TSL material (marble, wax, skin, jade, heavy cloth).
 * Optional `thicknessNode` (0 = thick/opaque, 1 = thin/translucent) modulates transmission per pixel.
 */
export function createSubsurfaceMaterial({
  name = 'subsurface-material',
  map = null,
  normalMap = null,
  thicknessNode = float(0.75),
  env = null,
  lightSets = {},
  config = SUBSURFACE_DEFAULTS,
  context: ctx = defaultContext,
} = {}) {
  const S = { ...SUBSURFACE_DEFAULTS, ...config };
  const base = new THREE.Color(S.colour);
  const scatter = new THREE.Color(S.scatterColor);

  const material = new THREE.MeshPhysicalNodeMaterial({
    name,
    color: base,
    map: map || null,
    normalMap: normalMap || null,
    roughness: S.roughness,
    metalness: 0,
    sheen: S.sheen,
    sheenRoughness: S.sheenRoughness,
    sheenColor: scatter,
  });

  const n = normalWorld.normalize();
  const l = ctx.sun.dir.normalize();
  const v = normalize(cameraPosition.sub(positionWorld));
  // Barré-Brisebois / Bouchard GDC approximation: back-scatter along distorted light vector + soft wrap
  const halfBack = normalize(l.negate().add(n.mul(S.distortion)));
  const backLobe = pow(max(dot(v, halfBack), 0), float(S.power));
  const wrap = max(dot(n, l).add(S.wrap).div(1 + S.wrap), 0);
  const grazing = float(1).sub(max(dot(n, v), 0)).pow(2.2);
  const scatterTerm = backLobe.add(wrap.mul(0.25)).add(grazing.mul(S.ambient)).mul(thicknessNode).mul(S.scale);

  material.emissiveNode = vec3(scatter.r, scatter.g, scatter.b)
    .mul(ctx.sun.colour)
    .mul(ctx.sun.strength.clamp(0, 1.5))
    .mul(scatterTerm);

  if (env) material.envMap = env;
  if (lightSets.dynamic) material.lightsNode = lightSets.dynamic;
  material.userData.trace = {
    color: base,
    map: map || null,
    normalMap: normalMap || null,
    roughness: S.roughness,
    metalness: 0,
    lost: 'subsurface back-scatter approximation',
  };
  return material;
}
