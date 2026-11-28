// Procedural 3D Starfield for WebGPU (`three/webgpu` + `three/tsl`):
// Generates individual 3D stars using depth-volume rejection sampling (`generateStar`) with
// realistic O/B/A/F/G/K/M blackbody stellar tints, depth-attenuated apparent magnitudes,
// optional subtle galactic-band clustering, atmospheric horizon twinkle, and diffraction glow
// on the brightest stars. Zero Perseus dependencies — 100% standalone & deterministic.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, vec2, vec3, vec4, float, uv, sin, smoothstep, exp, length, abs,
  time, instancedBufferAttribute,
} from 'three/tsl';

export const STARFIELD_DEFAULTS = {
  count: 4200,
  mode: 'dome', // 'dome' (360° sky shell) | 'frustum' (camera FOV cone rejection sampler)
  starDistance: { min: 1800, max: 4200 },
  fov: Math.PI / 3,
  cameraDistance: 200,
  minSize: 3.2,
  maxSize: 11.5,
  brightness: 2.2,
  twinkle: 0.24,
  galacticTilt: 0.58, // radians (~33°)
  galacticShare: 0.42, // fraction of stars gently concentrated along the galactic plane
  seed: 202607,
};

/** Realistic stellar blackbody palette (O/B blue-white → A white → F/G warm cream → K/M amber-orange). */
const SPECTRAL_PALETTE = [
  { weight: 0.08, rgb: [0.64, 0.78, 1.00] }, // O/B blue-white giant
  { weight: 0.24, rgb: [0.84, 0.91, 1.00] }, // A crisp blue-white
  { weight: 0.30, rgb: [0.98, 0.98, 1.00] }, // F pure white
  { weight: 0.20, rgb: [1.00, 0.94, 0.80] }, // G solar warm white
  { weight: 0.12, rgb: [1.00, 0.80, 0.56] }, // K golden orange
  { weight: 0.06, rgb: [1.00, 0.62, 0.42] }, // M warm amber dwarf
];

function createSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickSpectralColor(u) {
  let acc = 0;
  for (const entry of SPECTRAL_PALETTE) {
    acc += entry.weight;
    if (u <= acc) return entry.rgb;
  }
  return SPECTRAL_PALETTE[SPECTRAL_PALETTE.length - 1].rgb;
}

/**
 * Procedurally generates a single 3D star using depth-volume rejection sampling.
 *
 * - `mode: 'frustum'`: samples inside a perspective frustum bounded by `sin(fov) * (cameraDistance + z)`
 *   for `z in [starDistance.min, starDistance.max]` (rejecting any `(x, y)` outside `xyLimit`).
 * - `mode: 'dome'`: samples across a 3D spherical celestial shell `r in [starDistance.min, starDistance.max]`
 *   with optional galactic-plane clustering and hemisphere filtering (`y >= -0.05 * r`).
 */
export function generateStar({
  mode = STARFIELD_DEFAULTS.mode,
  fov = STARFIELD_DEFAULTS.fov,
  cameraDistance = STARFIELD_DEFAULTS.cameraDistance,
  starDistance = STARFIELD_DEFAULTS.starDistance,
  galacticTilt = STARFIELD_DEFAULTS.galacticTilt,
  galacticShare = STARFIELD_DEFAULTS.galacticShare,
  minSize = STARFIELD_DEFAULTS.minSize,
  maxSize = STARFIELD_DEFAULTS.maxSize,
  rng = Math.random,
} = {}) {
  const randomRange = (lo, hi) => lo + rng() * (hi - lo);
  const dMin = starDistance.min;
  const dMax = starDistance.max;
  let x = 0, y = 0, z = 0, dist = dMax;

  if (mode === 'frustum') {
    const sinFov = Math.sin(Math.min(Math.PI * 0.48, Math.max(0.05, fov)));
    const maxXY = sinFov * (cameraDistance + dMax);
    for (let guard = 0; guard < 128; guard++) {
      const cx = randomRange(-maxXY, maxXY);
      const cy = randomRange(-maxXY, maxXY);
      const cz = randomRange(dMin, dMax);
      const xyLimit = sinFov * (cameraDistance + cz);
      if (Math.abs(cx) > xyLimit || Math.abs(cy) > xyLimit) continue;
      x = cx; y = cy; z = cz;
      dist = cz;
      break;
    }
  } else {
    // 3D celestial shell rejection sampling (uniform in sphere + galactic band clustering)
    const inBand = rng() < galacticShare;
    const cosTilt = Math.cos(galacticTilt);
    const sinTilt = Math.sin(galacticTilt);
    for (let guard = 0; guard < 128; guard++) {
      const ux = randomRange(-1, 1);
      const uy = randomRange(-1, 1);
      const uz = randomRange(-1, 1);
      const lenSq = ux * ux + uy * uy + uz * uz;
      if (lenSq < 1e-4 || lenSq > 1) continue;
      const invLen = 1 / Math.sqrt(lenSq);
      let dx = ux * invLen;
      let dy = uy * invLen;
      let dz = uz * invLen;

      if (inBand) {
        // Compress latitude softly toward the tilted galactic equator
        const gLat = dy * cosTilt - dz * sinTilt;
        const gY = dy * sinTilt + dz * cosTilt;
        const spread = (rng() - 0.5) * 0.28 + (rng() - 0.5) * 0.16;
        const nLat = gLat * 0.24 + spread;
        const horiz = Math.sqrt(Math.max(0.02, 1 - nLat * nLat));
        const az = Math.atan2(gY, dx);
        const bx = Math.cos(az) * horiz;
        const by = nLat;
        const bz = Math.sin(az) * horiz;
        dx = bx;
        dy = by * cosTilt + bz * sinTilt;
        dz = -by * sinTilt + bz * cosTilt;
      }

      if (dy < -0.04) continue; // keep above horizon (small margin below for low camera tilt)
      dist = randomRange(dMin, dMax);
      x = dx * dist;
      y = dy * dist;
      z = dz * dist;
      break;
    }
  }

  // Closer stars appear subtly brighter; normalize world sprite size with distance so near stars stay crisp pinpoints
  const depthFactor = 1 - Math.max(0, Math.min(1, (dist - dMin) / Math.max(1e-4, dMax - dMin)));
  const magRoll = Math.pow(rng(), 4.2); // realistic power-law stellar luminosity distribution
  const luminosity = 0.22 + depthFactor * 0.35 + magRoll * 1.65;
  const distNorm = dist / Math.max(1, (dMin + dMax) * 0.5);
  const size = (minSize + (maxSize - minSize) * (0.14 * depthFactor + 0.86 * magRoll)) * distNorm;
  const color = pickSpectralColor(rng());
  const heroSpike = magRoll > 0.78 ? (magRoll - 0.78) / 0.22 : 0;

  return {
    x,
    y,
    z,
    distance: dist,
    depthFactor,
    luminosity,
    size,
    color,
    heroSpike,
    twinklePhase: rng() * Math.PI * 2,
    twinkleSpeed: 1.2 + rng() * 3.4,
  };
}

/**
 * Generates an array of `count` procedural 3D stars using `generateStar()`.
 */
export function generateStarCatalog(options = {}) {
  const count = options.count ?? STARFIELD_DEFAULTS.count;
  const rng = options.rng || createSeededRng(options.seed ?? STARFIELD_DEFAULTS.seed);
  const stars = new Array(count);
  for (let i = 0; i < count; i++) {
    stars[i] = generateStar({ ...options, rng });
  }
  return stars;
}

/**
 * Creates a WebGPU GPU-instanced 3D procedural starfield (`THREE.Sprite` + `SpriteNodeMaterial`)
 * that automatically fades with `visibilityUniform` (e.g. `sky.uniforms.stars`), rotates around
 * the celestial pole with `spinUniform`, twinkles naturally near the horizon, and renders
 * soft diffraction flares on the brightest stars.
 */
export function createStarfield(scene, {
  count = STARFIELD_DEFAULTS.count,
  mode = STARFIELD_DEFAULTS.mode,
  starDistance = STARFIELD_DEFAULTS.starDistance,
  fov = STARFIELD_DEFAULTS.fov,
  cameraDistance = STARFIELD_DEFAULTS.cameraDistance,
  minSize = STARFIELD_DEFAULTS.minSize,
  maxSize = STARFIELD_DEFAULTS.maxSize,
  brightness = STARFIELD_DEFAULTS.brightness,
  twinkle = STARFIELD_DEFAULTS.twinkle,
  galacticTilt = STARFIELD_DEFAULTS.galacticTilt,
  galacticShare = STARFIELD_DEFAULTS.galacticShare,
  seed = STARFIELD_DEFAULTS.seed,
  visibilityUniform = null,
  spinUniform = null,
  pole = new THREE.Vector3(0, 0.574, -0.819).normalize(),
} = {}) {
  const catalog = generateStarCatalog({
    count, mode, starDistance, fov, cameraDistance, minSize, maxSize, galacticTilt, galacticShare, seed,
  });

  const posData = new Float32Array(count * 4);  // xyz = position, w = apparent size
  const colData = new Float32Array(count * 4);  // rgb = spectral color * luminosity, w = heroSpike
  const twData = new Float32Array(count * 2);   // x = phase, y = speed

  for (let i = 0; i < count; i++) {
    const st = catalog[i];
    posData[i * 4] = st.x;
    posData[i * 4 + 1] = st.y;
    posData[i * 4 + 2] = st.z;
    posData[i * 4 + 3] = st.size;

    colData[i * 4] = st.color[0] * st.luminosity;
    colData[i * 4 + 1] = st.color[1] * st.luminosity;
    colData[i * 4 + 2] = st.color[2] * st.luminosity;
    colData[i * 4 + 3] = st.heroSpike;

    twData[i * 2] = st.twinklePhase;
    twData[i * 2 + 1] = st.twinkleSpeed;
  }

  const uVis = visibilityUniform || uniform(1);
  const uSpin = spinUniform || uniform(0);
  const uBright = uniform(brightness);
  const uTwinkle = uniform(twinkle);
  const uOrigin = uniform(new THREE.Vector3());
  const uScale = uniform(1);

  const aPos = instancedBufferAttribute(new THREE.InstancedBufferAttribute(posData, 4));
  const aCol = instancedBufferAttribute(new THREE.InstancedBufferAttribute(colData, 4));
  const aTw = instancedBufferAttribute(new THREE.InstancedBufferAttribute(twData, 2));

  // Rodrigues rotation of every 3D star around the celestial pole as the night progresses
  const poleVec = vec3(pole.x, pole.y, pole.z);
  const rotatedPos = Fn(() => {
    const p = aPos.xyz;
    const c = uSpin.cos();
    const s = uSpin.sin();
    return p.mul(c).add(poleVec.cross(p).mul(s)).add(poleVec.mul(poleVec.dot(p)).mul(float(1).sub(c)));
  })();

  const material = new THREE.SpriteNodeMaterial({
    name: 'procedural-starfield',
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  material.userData.trace = false;

  material.positionNode = rotatedPos.mul(uScale).add(uOrigin);
  material.scaleNode = aPos.w.mul(uScale).mul(uVis.greaterThan(0.001).select(float(1), float(0)));

  // Crisp pinpoint Gaussian star core + delicate halo + subtle 4-point diffraction glint on brightest hero stars
  const colorNode = Fn(() => {
    const p = uv().sub(0.5).mul(2.0);
    const r = length(p);
    const core = exp(r.mul(r).mul(-38.0));
    const halo = exp(r.mul(r).mul(-9.5)).mul(0.14);
    const spikeH = exp(abs(p.y).mul(34.0).negate()).mul(exp(abs(p.x).mul(5.2).negate()));
    const spikeV = exp(abs(p.x).mul(34.0).negate()).mul(exp(abs(p.y).mul(5.2).negate()));
    const spikes = spikeH.add(spikeV).mul(aCol.w).mul(0.45);

    // Horizon fade & slightly stronger atmospheric scintillation near the horizon
    const elev = rotatedPos.y.div(rotatedPos.length().max(1.0));
    const horizonFade = smoothstep(0.01, 0.16, elev);
    const scinAmp = uTwinkle.mul(float(1.45).sub(elev.clamp(0, 1).mul(0.65)));
    const scin = sin(time.mul(aTw.y).add(aTw.x)).mul(scinAmp).add(float(1.0).sub(scinAmp));

    const shape = core.add(halo).add(spikes).mul(smoothstep(1.0, 0.65, r));
    const alpha = shape.mul(uVis).mul(horizonFade).mul(scin).clamp(0, 1);
    const rgb = aCol.rgb.mul(uBright).mul(shape.add(core.mul(0.9))).mul(scin).mul(horizonFade).mul(uVis);
    return vec4(rgb, alpha);
  })();

  material.colorNode = colorNode;

  const sprite = new THREE.Sprite(material);
  sprite.count = count;
  sprite.frustumCulled = false;
  sprite.renderOrder = 1001; // Drawn right after sky dome (1000), occluded by all scene geometry!
  sprite.name = 'starfield';
  sprite.userData.trace = false;
  if (scene) scene.add(sprite);

  return {
    sprite,
    material,
    catalog,
    count,
    uniforms: {
      visibility: uVis,
      spin: uSpin,
      brightness: uBright,
      twinkle: uTwinkle,
      origin: uOrigin,
      scale: uScale,
    },
    follow(target) {
      if (target) uOrigin.value.copy(target);
    },
    /** Scales star positions and sprite size by `k` so stars keep their on-screen size when the sky shrinks or grows. */
    setScale(k) {
      uScale.value = k;
    },
    dispose() {
      if (scene) scene.remove(sprite);
      material.dispose();
    },
  };
}
