// Cinematic WebGPU Rainstorm system inspired by velocity-aligned cylindrical rain streaks:
// - 12,000 GPU-instanced camera-facing velocity-aligned raindrop ribbons (`cross(fallDir, toCam)`)
//   with distance-adaptive anti-aliased width, tapered head/tail alpha, near/far distance fades,
//   and seamless world-space wrapping around the active camera (0 CPU per-drop updates!)
// - Real-time wind tilt driven by `ctx.wind.toward` & `ctx.wind.strength`
// - Dedicated `ctx.surface.rain` uniform (0 when dry, 0..1 only when actively raining) +
//   smooth `ctx.surface.wet` surface wetness ramp & procedural double-pulse lightning flashes
import * as THREE from 'three/webgpu';
import {
  Fn, positionLocal, cameraPosition, uv, vec2, vec3, vec4, float, uniform,
  attribute, floor, cross, normalize, mix, smoothstep,
} from 'three/tsl';
import { defaultContext } from './context.js';

export const STORM_DEFAULTS = {
  rainCount: 12000,
  boxXZ: 64,
  boxY: 32,
  fallSpeed: 42,
  minLength: 0.14,
  maxLength: 1.35,
  minWidth: 0.0025,
  maxWidth: 0.024,
  baseOpacity: 0.22,
  color: '#d6e4f2',
  wetTarget: 0.92,
  wetRampUp: 0.65,
  wetDrySpeed: 0.35,
  lightningMinGap: 4.5,
  lightningMaxGap: 11.0,
};

/**
 * Creates a live toggleable WebGPU rainstorm controller with 12,000 velocity-aligned
 * camera-facing rain streaks, active-rain puddle uniform (`ctx.surface.rain`),
 * dynamic wetness ramping (`ctx.surface.wet`), mist boost, and lightning flashes.
 */
export function createStormSystem(scene, {
  sky = null,
  rainCount = STORM_DEFAULTS.rainCount,
  boxXZ = STORM_DEFAULTS.boxXZ,
  boxY = STORM_DEFAULTS.boxY,
  fallSpeed = STORM_DEFAULTS.fallSpeed,
  minLength = STORM_DEFAULTS.minLength,
  maxLength = STORM_DEFAULTS.maxLength,
  minWidth = STORM_DEFAULTS.minWidth,
  maxWidth = STORM_DEFAULTS.maxWidth,
  baseOpacity = STORM_DEFAULTS.baseOpacity,
  color = STORM_DEFAULTS.color,
  wetTarget = STORM_DEFAULTS.wetTarget,
  enabled = false,
  context: ctx = defaultContext,
} = {}) {
  const group = new THREE.Group();
  group.name = 'storm-system';
  scene.add(group);

  // Overhead lightning flash directional light (intensity 0 except during lightning pulses)
  const lightningLight = new THREE.DirectionalLight('#c4dcff', 0);
  lightningLight.position.set(18, 42, -16);
  group.add(lightningLight, lightningLight.target);

  // Unit quad instanced `rainCount` times; shaped into velocity-aligned billboards in TSL
  const geom = new THREE.PlaneGeometry(1, 1);
  const seedPosArr = new Float32Array(rainCount * 3);
  const seedRandArr = new Float32Array(rainCount * 2);
  let s = 1337;
  const rand = () => { s = (s * 1664525 + 1013904223) | 0; return ((s >>> 0) % 100000) / 100000; };
  for (let i = 0; i < rainCount; i++) {
    seedPosArr[i * 3] = rand() * boxXZ;
    seedPosArr[i * 3 + 1] = rand() * boxY;
    seedPosArr[i * 3 + 2] = rand() * boxXZ;
    seedRandArr[i * 2] = rand();     // streak length variance
    seedRandArr[i * 2 + 1] = rand(); // streak width variance
  }
  geom.setAttribute('rainSeedPos', new THREE.InstancedBufferAttribute(seedPosArr, 3));
  geom.setAttribute('rainSeedRand', new THREE.InstancedBufferAttribute(seedRandArr, 2));

  const intensityUniform = uniform(enabled ? 1 : 0);
  const flashUniform = uniform(0);
  const fallDirUniform = uniform(new THREE.Vector3(0, -1, 0));
  const driftUniform = uniform(new THREE.Vector3(0, 0, 0));
  const colorUniform = uniform(new THREE.Color(color));
  const opacityUniform = uniform(baseOpacity);

  // Pure positive modulo wrap into [0, span)
  const wrap = (val, span) => val.sub(floor(val.div(span)).mul(span));
  const fBoxXZ = float(boxXZ);
  const fHalfXZ = float(boxXZ * 0.5);
  const fBoxY = float(boxY);

  const computeDropWorldPos = () => {
    const sp = attribute('rainSeedPos', 'vec3');
    const wx = wrap(sp.x.add(driftUniform.x).sub(cameraPosition.x).add(fHalfXZ), fBoxXZ).sub(fHalfXZ).add(cameraPosition.x);
    const wz = wrap(sp.z.add(driftUniform.z).sub(cameraPosition.z).add(fHalfXZ), fBoxXZ).sub(fHalfXZ).add(cameraPosition.z);
    const minY = cameraPosition.y.sub(5.0).max(0.0);
    const wy = wrap(sp.y.add(driftUniform.y).sub(minY), fBoxY).add(minY);
    return vec3(wx, wy, wz);
  };

  // True velocity-aligned camera-facing cylindrical billboard with distance-adaptive anti-aliased width
  const positionNode = Fn(() => {
    const dropPos = computeDropWorldPos();
    const r = attribute('rainSeedRand', 'vec2');
    const dir = normalize(fallDirUniform);
    const toCamVec = cameraPosition.sub(dropPos);
    const dist = toCamVec.length().max(0.001);
    const toCam = toCamVec.div(dist);
    const side = normalize(cross(dir, toCam));

    const len = mix(float(minLength), float(maxLength), r.x);
    const width = mix(float(minWidth), float(maxWidth), r.y).max(dist.mul(0.0006));

    return dropPos
      .add(side.mul(positionLocal.x.mul(width)))
      .add(dir.negate().mul(positionLocal.y.mul(len)));
  })();

  const dropDistVarying = Fn(() => {
    const dropPos = computeDropWorldPos();
    return cameraPosition.sub(dropPos).length();
  })().toVarying('vRainDist');

  // Tapered head/tail streak + soft cross-ribbon falloff + smooth near/far distance curtain fade
  const opacityNode = Fn(() => {
    const dist = dropDistVarying;
    const t = uv();
    const fadeBottom = smoothstep(0.0, 0.22, t.y);
    const fadeTop = smoothstep(1.0, 0.72, t.y);
    const fadeCross = smoothstep(0.0, 0.45, float(1.0).sub(t.x.sub(0.5).abs().mul(2.0)));
    const fadeNear = smoothstep(2.2, 8.5, dist);
    const fadeFar = smoothstep(fHalfXZ, float(boxXZ * 0.34), dist);
    return opacityUniform
      .mul(intensityUniform)
      .mul(float(1.0).add(flashUniform.mul(1.25)))
      .mul(fadeBottom)
      .mul(fadeTop)
      .mul(fadeCross)
      .mul(fadeNear)
      .mul(fadeFar);
  })();

  const rainMat = new THREE.MeshBasicNodeMaterial({
    name: 'storm-rain-streaks',
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  rainMat.userData.trace = false;
  rainMat.positionNode = positionNode;
  rainMat.colorNode = colorUniform.mul(float(1.0).add(flashUniform.mul(2.2)));
  rainMat.opacityNode = opacityNode;

  const rainMesh = new THREE.InstancedMesh(geom, rainMat, rainCount);
  rainMesh.frustumCulled = false;
  rainMesh.renderOrder = 12;
  rainMesh.userData.trace = false;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < rainCount; i++) rainMesh.setMatrixAt(i, ident);
  rainMesh.instanceMatrix.needsUpdate = true;
  rainMesh.visible = !!enabled;
  group.add(rainMesh);

  let isEnabled = !!enabled;
  let wetBaseline = ctx.surface.wet.value;
  let fogBaseline = sky && sky.uniforms && sky.uniforms.fogScale ? sky.uniforms.fogScale.value : 1;
  let intensity = enabled ? 1 : 0;
  let flashLevel = 0;
  let flashTimer = 0;
  let nextBoltIn = 3.2;

  if (ctx.surface.rain) ctx.surface.rain.value = intensity;

  function triggerLightning() {
    flashTimer = 0.42;
    lightningLight.position.set(
      (Math.random() - 0.5) * 60,
      36 + Math.random() * 20,
      (Math.random() - 0.5) * 60,
    );
  }

  return {
    group,
    rainMesh,
    lightningLight,
    intensityUniform,
    flashUniform,
    colorUniform,
    opacityUniform,
    get enabled() { return isEnabled; },
    get intensity() { return intensity; },
    get wetness() { return ctx.surface.wet.value; },
    get flash() { return flashLevel; },

    setEnabled(on) {
      const next = !!on;
      if (next === isEnabled) return;
      if (next) {
        wetBaseline = ctx.surface.wet.value;
        if (sky && sky.uniforms && sky.uniforms.fogScale) fogBaseline = sky.uniforms.fogScale.value;
        nextBoltIn = 2.4;
      }
      isEnabled = next;
    },

    triggerLightning,

    update(dt = 1 / 60) {
      const safeDt = Math.max(0, Math.min(dt, 0.1));
      const target = isEnabled ? 1 : 0;
      const rate = isEnabled ? STORM_DEFAULTS.wetRampUp : STORM_DEFAULTS.wetDrySpeed;
      intensity += (target - intensity) * (1 - Math.exp(-safeDt * rate * 2.4));
      if (Math.abs(intensity - target) < 0.004) intensity = target;

      intensityUniform.value = intensity;
      if (ctx.surface.rain) ctx.surface.rain.value = intensity;
      rainMesh.visible = intensity > 0.01;

      if (intensity > 0.01) {
        // Compute live wind-slanted rain velocity and accumulate smooth wrap drift
        const wStrength = Math.min(2.0, Math.max(0, ctx.wind.strength.value));
        const lean = 0.26 * wStrength;
        const vx = ctx.wind.toward.value.x * lean * fallSpeed;
        const vy = -fallSpeed;
        const vz = ctx.wind.toward.value.y * lean * fallSpeed;
        fallDirUniform.value.set(vx, vy, vz).normalize();

        const wrapJS = (v, span) => ((v % span) + span) % span;
        driftUniform.value.x = wrapJS(driftUniform.value.x + vx * safeDt, boxXZ);
        driftUniform.value.y = wrapJS(driftUniform.value.y + vy * safeDt, boxY);
        driftUniform.value.z = wrapJS(driftUniform.value.z + vz * safeDt, boxXZ);

        // Ramp global wetness & atmospheric storm haze
        const desiredWet = wetBaseline + (wetTarget - wetBaseline) * intensity;
        ctx.surface.wet.value = Math.max(0, Math.min(1, desiredWet));
        if (sky && sky.uniforms && sky.uniforms.fogScale) {
          sky.uniforms.fogScale.value = fogBaseline * (1 + intensity * 0.45);
        }
      } else if (!isEnabled && (wetBaseline !== ctx.surface.wet.value || (sky && sky.uniforms && sky.uniforms.fogScale && sky.uniforms.fogScale.value !== fogBaseline))) {
        // Already settled back to dry baseline
        ctx.surface.wet.value = wetBaseline;
        if (sky && sky.uniforms && sky.uniforms.fogScale) {
          sky.uniforms.fogScale.value = fogBaseline;
        }
      }

      // Double-pulse lightning envelope
      if (isEnabled) {
        nextBoltIn -= safeDt;
        if (nextBoltIn <= 0) {
          triggerLightning();
          nextBoltIn = STORM_DEFAULTS.lightningMinGap + Math.random() * (STORM_DEFAULTS.lightningMaxGap - STORM_DEFAULTS.lightningMinGap);
        }
      }

      if (flashTimer > 0) {
        flashTimer = Math.max(0, flashTimer - safeDt);
        const p = 1 - flashTimer / 0.42;
        const pulse1 = Math.exp(-Math.pow((p - 0.12) / 0.07, 2));
        const pulse2 = 0.72 * Math.exp(-Math.pow((p - 0.38) / 0.11, 2));
        flashLevel = Math.min(1, pulse1 + pulse2);
      } else {
        flashLevel = 0;
      }
      flashUniform.value = flashLevel;
      lightningLight.intensity = flashLevel * 9.5;
    },

    dispose() {
      if (ctx.surface.rain) ctx.surface.rain.value = 0;
      scene.remove(group);
      geom.dispose();
      rainMat.dispose();
    },
  };
}
