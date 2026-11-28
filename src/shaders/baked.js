// Hybrid baked + live lighting shader utilities:
// - `SkyReflection`: specular-only PMREM environment node (diffuse comes from the lightmap;
//   specular and optional clearcoat reflections are scaled by baked sky visibility).
// - `applyBakedLight`: wires dual lightmap + lamp glowmap, baked AO/sun visibility (`aovis`),
//   distance-faded baked sun shadow past CSM reach, and `SkyReflection`.
// - `applyFarLight`: full diffuse + specular PMREM sky light for distant geometry.
import * as THREE from 'three/webgpu';
import { uv, texture, vec3, float, mix, smoothstep, clamp, max, dot, positionView, materialLightMap } from 'three/tsl';
import { defaultContext } from '../context.js';

export const BAKED_FLOOR = { occlusion: 0.3, sky: 0.1 };
export const BAKED_AO = { amount: 0 };
export const BAKED_SUN = { band: 0.2 };
export const SKY_LIGHT = { specular: 0.5, far: 1.0 };

/**
 * Specular-only environment node: adds PMREM radiance (and clearcoat radiance if present)
 * scaled by `visibility`, while discarding diffuse irradiance already supplied by a lightmap.
 */
export class SkyReflection extends THREE.EnvironmentNode {
  constructor(envNode, visibility) {
    super(envNode);
    this.visibility = visibility;
  }
  setup(builder) {
    const context = builder.context;
    const radiance = context.radiance, irradiance = context.iblIrradiance;
    const model = context.lightingModel, coat = model && model.clearcoatRadiance;
    context.radiance = vec3().toVar('skyRadiance');
    context.iblIrradiance = vec3().toVar('skyIrradiance');
    if (coat) model.clearcoatRadiance = vec3().toVar('skyClearcoat');
    super.setup(builder);
    radiance.addAssign(context.radiance.mul(this.visibility));
    if (coat) {
      coat.addAssign(model.clearcoatRadiance.mul(this.visibility));
      model.clearcoatRadiance = coat;
    }
    context.radiance = radiance;
    context.iblIrradiance = irradiance;
  }
}

/**
 * Configures a TSL node material for hybrid baked + live directional lighting.
 * `lightmap`: `{ texture, intensity, sky?, glow? }` (optional `glow`: separate lamp/neon bake).
 * `aovis`: optional texture storing baked AO (R) and baked sun visibility (G) on `uv(1)`.
 */
export function applyBakedLight(material, {
  lightmap,
  aovis = null,
  env = null,
  lightSets = {},
  quality = {},
  reflect = true,
  bakedSun = true,
  glow = true,
  floor = BAKED_FLOOR,
  ao = BAKED_AO,
  sunBand = BAKED_SUN,
  skyLight = SKY_LIGHT,
  context: ctx = defaultContext,
} = {}) {
  if (!lightmap) return material;
  material.lightMap = lightmap.texture;
  material.lightMapIntensity = lightmap.intensity ?? 1;
  const least = float(floor.sky * (lightmap.sky ?? 1.6));
  const lamps = glow && lightmap.glow
    ? texture(lightmap.glow, uv(1)).rgb.mul(ctx.bakedLight.lamps)
    : vec3(0, 0, 0);
  material.setupLightMap = () => new THREE.IrradianceNode(max(materialLightMap, least).mul(ctx.bakedLight.light).add(lamps));

  const baked = aovis && (bakedSun || ao.amount > 0) ? texture(aovis, uv(1)) : null;
  material.aoNode = (baked && ao.amount > 0
    ? mix(float(1), max(baked.r, floor.occlusion), ao.amount)
    : float(1)
  ).mul(material.userData.occlusion || float(1));

  if (bakedSun && baked) {
    const reach = quality.shadowReach || 80;
    const far = smoothstep(reach * (1 - sunBand.band), reach, positionView.length());
    material.receivedShadowNode = (shadow) => shadow.mul(mix(float(1), smoothstep(0.08, 0.6, baked.g), ctx.surface.sunVisible.mul(far)));
  }

  if (lightSets.still) material.lightsNode = lightSets.still;
  if (reflect && env && quality.skySpecular !== false && skyLight.specular > 0) {
    const seen = clamp(dot(materialLightMap, vec3(0.2126, 0.7152, 0.0722)).div(lightmap.sky ?? 1.6), 0, 1);
    material.envMapIntensity = skyLight.specular;
    material.setupEnvironment = () => new SkyReflection(texture(env), seen);
  }
  return material;
}

/** Configures a distant material with the live directional sun and full PMREM sky IBL. */
export function applyFarLight(material, { env = null, lightSets = {}, skyLight = SKY_LIGHT } = {}) {
  if (lightSets.far) material.lightsNode = lightSets.far;
  if (env) {
    material.envMap = env;
    material.envMapIntensity = skyLight.far;
  }
  return material;
}
