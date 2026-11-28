// TSL foliage & vegetation shaders:
// - `swayFoliage`: crown-to-tip wind sway with gust delay and leaf rustle
// - `fadeMask`: screen-space Interleaved Gradient Noise (IGN) dithered LOD cross-fade
// - `createFoliageMaterial`: distance-adaptive alpha test, edge-on card fade, backlit translucency,
//   optional spherical volume-normal bending, wind animation, and LOD fade
import * as THREE from 'three/webgpu';
import {
  attribute, texture, uv, vec3, vec4, float, mix, smoothstep, max, dot, cross, normalize, inverseSqrt,
  dFdx, dFdy, positionView, positionWorld, positionLocal, normalViewGeometry, cameraPosition, sin, time,
  fract, screenCoordinate, distance, step, cameraViewMatrix, transpose,
} from 'three/tsl';
import { gustAt, windDirection, instanceXZ, toInstance, WIND } from '../wind.js';
import { defaultContext } from '../context.js';

export const FROND = { lean: 0.11, lift: 0.04, rustle: 0.014, rustleRate: 4.3 };

export const FOLIAGE_PRESETS = {
  leaf: {
    alphaTest: 0.42, alphaFar: 0.2, alphaReach: [8, 45],
    edgeOn: [0.07, 0.3],
    normalStrength: 1.0,
    shade: [0.62, 0.45], ambient: [0.55, 0.15],
    tone: [0.78, 1.14],
    backlit: 0.5, backlitPower: 3, backlitLeafy: 0.45,
    roughness: [0.86, 0.5], specular: [0.3, 0.8],
    wind: { lean: 0.07, flutter: 0.011, flutterRate: 6.1 },
  },
  frond: {
    volume: { amount: 0.35, heart: 0.6 },
    transmit: { amount: 0.22, wrap: 0.2 },
    alphaTest: 0.4, alphaFar: 0.16, alphaReach: [10, 70],
    edgeOn: [0.03, 0.14],
    normalStrength: 0.9,
    shade: [0.5, 0.42], ambient: [0.3, 0.3],
    tone: [0.86, 1.14],
    backlit: 0.75, backlitPower: 2.5, backlitLeafy: 1, backlitTint: [1.0, 1.05, 0.45],
    under: [0.74, 0.86, 0.6],
    roughness: [0.8, 0.52], specular: [0.25, 0.7],
    gain: [1.12, 1.12, 1.02],
  },
  grass: {
    alphaTest: 0.36, alphaFar: 0.14, alphaReach: [6, 40],
    edgeOn: [0.04, 0.2],
    normalStrength: 0.6,
    shade: [0.5, 0.5], ambient: [0.5, 0.5],
    tone: [0.8, 1.15],
    backlit: 0.5, backlitPower: 3, backlitLeafy: 1, backlitTint: [1.0, 1.0, 0.6],
    roughness: [0.85, 0.7], specular: [0.2, 0.4],
    gain: [1.05, 1.05, 1.0],
    wind: { lean: 0.035, flutter: 0.008, flutterRate: 5.3 },
  },
};

/**
 * Screen-space Interleaved Gradient Noise (IGN) dither mask for smooth LOD cross-fading and distance culling.
 * Expects instanced attributes `windOrigin` (vec2), `plantInfo` (vec4, z = ground y), and `plantFade` (vec4: nearA, nearB, farA, farB).
 */
export function fadeMask({ context: ctx = defaultContext } = {}) {
  const at = attribute('windOrigin', 'vec2');
  const band = attribute('plantFade', 'vec4');
  const d = distance(vec3(at.x, attribute('plantInfo', 'vec4').z, at.y), ctx.fade.eye);
  const keepNear = smoothstep(band.x, band.y, d);
  const goneFar = smoothstep(band.z, band.w, d);
  const p = screenCoordinate.xy.add(ctx.fade.frame.mul(5.588238));
  const h = fract(fract(p.x.mul(0.06711056).add(p.y.mul(0.00583715))).mul(52.9829189));
  return h.lessThan(keepNear).and(h.greaterThanEqual(goneFar));
}

/**
 * Applies crown-to-tip wind sway to a foliage material using `windOrigin` / `windTurn` instance attributes.
 */
export function swayFoliage(material, { crown = [0, 7, 0], reach = 5, weight = null, config = FROND, windConfig = WIND, context: ctx = defaultContext } = {}) {
  const p = positionLocal, F = { ...FROND, ...config };
  const out = p.sub(vec3(...crown));
  const along = weight || smoothstep(0.08, 1.0, out.length().div(reach));
  const w = along.mul(along);
  const gust = gustAt(instanceXZ().add(out.xz.mul(0.5)), windConfig, ctx);
  const rustle = sin(time.mul(F.rustleRate).add(p.x.mul(5.1)).add(p.z.mul(4.3)).add(instanceXZ().x)).mul(F.rustle).mul(gust);
  const push = toInstance(windDirection(ctx).mul(gust.mul(F.lean).add(rustle.mul(0.6))));
  material.positionNode = p.add(push.add(vec3(0, gust.mul(F.lift).add(rustle), 0)).mul(w));
  return material;
}

function relief(normalTex, strength, mipBias, facing = null) {
  const dp1 = dFdx(positionView), dp2 = dFdy(positionView), d1 = dFdx(uv()), d2 = dFdy(uv());
  const face = normalize(cross(dp1, dp2));
  const dp2perp = cross(dp2, face), dp1perp = cross(face, dp1);
  const tangent = dp2perp.mul(d1.x).add(dp1perp.mul(d2.x)), bitangent = dp2perp.mul(d1.y).add(dp1perp.mul(d2.y));
  const inv = inverseSqrt(max(dot(tangent, tangent), dot(bitangent, bitangent)).max(1e-12));
  const bump = texture(normalTex, uv()).bias(mipBias).xyz.mul(2).sub(1);
  const bent = normalize((facing ? normalViewGeometry.mul(facing) : normalViewGeometry).add(tangent.mul(inv).mul(bump.x).add(bitangent.mul(inv).mul(bump.y)).mul(strength)));
  return { face, bent };
}

/**
 * Alpha-tested leaf/frond/grass card material with distance-adaptive alpha threshold,
 * edge-on card fade, backlit translucency, optional wind sway, and optional IGN LOD fade.
 */
export function createFoliageMaterial({
  name = 'foliage',
  albedo,
  normal = null,
  preset = FOLIAGE_PRESETS.leaf,
  sunDir: toSun = null,
  lightSets = {},
  sway = null,
  crownHeight = null,
  useLodFade = false,
  windConfig = WIND,
  context: ctx = defaultContext,
} = {}) {
  const T = preset;
  const material = new THREE.MeshPhysicalNodeMaterial({ name, side: THREE.DoubleSide, metalness: 0 });
  const data = attribute('color', 'vec4');
  const texel = texture(albedo, uv()).bias(ctx.mip.bias);
  const leafy = smoothstep(0.0, 0.07, texel.g.sub(texel.r));
  if (toSun && !ctx.sun.set) { ctx.sun.dir.value.copy(toSun).normalize(); ctx.sun.set = true; }
  const sunDir = ctx.sun.dir;
  const toEye = normalize(cameraPosition.sub(positionWorld));
  const through = max(dot(toEye.negate(), sunDir), 0).pow(T.backlitPower).mul(T.backlit)
    .mul(mix(float(1), float(T.backlitLeafy), leafy)).mul(ctx.sun.strength.min(1));

  let colour = texel.rgb.mul(mix(T.tone[0], T.tone[1], data.g)).mul(mix(mix(float(T.shade[0]), float(T.shade[1]), leafy), float(1), data.r));
  colour = T.backlitTint ? colour.mul(vec3(1).add(vec3(...T.backlitTint).mul(through))) : colour.mul(through.add(1));
  if (T.gain) colour = colour.mul(vec3(...T.gain));
  if (T.fill) material.emissiveNode = colour.mul(vec3(...T.fill)).mul(data.r);

  let face = normalize(cross(dFdx(positionView), dFdy(positionView)));
  let bent = normalViewGeometry;
  if (normal) {
    const r = relief(normal, T.normalStrength, ctx.mip.bias);
    face = r.face;
    bent = r.bent;
  }
  if (T.volume && crownHeight !== null) {
    const info = attribute('plantInfo', 'vec4'), foot = instanceXZ();
    const heart = vec3(foot.x, info.z.add(info.y.mul(crownHeight - T.volume.heart)), foot.y);
    const round = cameraViewMatrix.mul(vec4(normalize(positionWorld.sub(heart)), 0)).xyz;
    bent = normalize(mix(bent, round, T.volume.amount));
  }

  const view = normalize(positionView);
  if (T.under) {
    const towardEye = face.mul(dot(face, view).sign().negate());
    const top = smoothstep(-0.25, 0.25, dot(towardEye, normalViewGeometry));
    colour = colour.mul(mix(vec3(...T.under), vec3(1), top));
  }

  const facing = max(smoothstep(T.edgeOn[0], T.edgeOn[1], dot(face, view).abs()), step(0.995, data.a));
  material.colorNode = vec4(colour, texel.a);
  material.userData.directedLighting = { kitMaterial: true };
  material.userData.trace = {
    map: albedo,
    normalMap: normal || null,
    alphaTest: T.alphaTest,
    roughness: T.roughness[1],
    side: THREE.DoubleSide,
    lost: 'vertex tone/shade, backlit translucency, edge-on fade',
  };
  material.opacityNode = facing;
  material.alphaTest = T.alphaTest;
  const far = smoothstep(T.alphaReach[0], T.alphaReach[1], positionView.z.negate());
  material.alphaTestNode = mix(float(T.alphaTest), float(T.alphaFar), far);
  material.roughnessNode = mix(float(T.roughness[0]), float(T.roughness[1]), leafy);
  material.aoNode = mix(data.r, float(1), mix(float(T.ambient[0]), float(T.ambient[1]), leafy));
  material.normalNode = bent;
  material.specularIntensityNode = mix(float(T.specular[0]), float(T.specular[1]), leafy).mul(smoothstep(0.0, 0.35, dot(bent, view.negate())));

  if (T.transmit) {
    const n = transpose(cameraViewMatrix).mul(vec4(bent, 0)).xyz;
    const back = max(dot(n, sunDir).negate().add(T.transmit.wrap).div(1 + T.transmit.wrap), 0);
    const tint = T.backlitTint ? vec3(...T.backlitTint) : vec3(1, 1, 1);
    material.emissiveNode = texel.rgb.mul(tint).mul(ctx.sun.colour).mul(ctx.sun.strength.mul(5 / Math.PI))
      .mul(back).mul(T.transmit.amount).mul(leafy).mul(data.r.mix(float(0.4), float(1)));
  }

  if (typeof sway === 'function') {
    sway(material, data);
  } else if (sway && T.wind) {
    const p = positionLocal, W = T.wind, gust = gustAt(instanceXZ(), windConfig, ctx);
    const flutter = sin(time.mul(W.flutterRate).add(data.a.mul(6.283)).add(p.x.mul(3.1)).add(p.y.mul(2.3))).mul(W.flutter).mul(gust);
    const push = toInstance(windDirection(ctx).mul(gust.mul(W.lean).add(flutter)));
    const local = vec3(push.x.mul(attribute('plantInfo', 'vec4').x), push.y, push.z).div(attribute('plantInfo', 'vec4').y);
    material.positionNode = p.add(local.add(vec3(0, flutter.mul(0.4).sub(gust.mul(W.lean * 0.25)), 0)).mul(data.b));
  }

  if (lightSets.dynamic) material.lightsNode = lightSets.dynamic;
  if (useLodFade) material.maskNode = fadeMask({ context: ctx });
  return material;
}
