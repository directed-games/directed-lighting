// LTC Area Lights (`RectAreaLight`) and Pooled Shadow-Casting `SpotLight`s (with cookie/gobo textures).
import * as THREE from 'three/webgpu';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { defaultContext } from './context.js';
import { enableShadowLayer } from './shadows.js';

let ltcInitialized = false;

/** Initializes Linearly Transformed Cosines (LTC) lookup textures for WebGPU `RectAreaLight`s (idempotent). */
export function initAreaLights() {
  if (ltcInitialized) return true;
  RectAreaLightTexturesLib.init();
  if (THREE.RectAreaLightNode && typeof THREE.RectAreaLightNode.setLTC === 'function') {
    THREE.RectAreaLightNode.setLTC(RectAreaLightTexturesLib);
  }
  ltcInitialized = true;
  return true;
}

/**
 * Creates a physical LTC `RectAreaLight` (windows, neon light panels, studio softboxes) with an
 * optional matching emissive diffuser panel mesh so reflections & bloom see the physical source.
 */
export function createAreaLight(scene, {
  colour = '#ffcf9e',
  intensity = 8,
  width = 3,
  height = 1.2,
  position = [0, 3, 0],
  lookAt = [0, 0, 0],
  panel = true,
  panelGlow = 3.2,
} = {}) {
  initAreaLights();
  const light = new THREE.RectAreaLight(colour, intensity, width, height);
  light.position.set(position[0], position[1], position[2]);
  light.lookAt(lookAt[0], lookAt[1], lookAt[2]);
  scene.add(light);

  let mesh = null;
  if (panel) {
    const col = new THREE.Color(colour);
    const mat = new THREE.MeshStandardNodeMaterial({
      name: 'area-light-panel',
      color: 0x080808,
      emissive: col,
      emissiveIntensity: panelGlow,
      roughness: 0.25,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    mat.userData.trace = { color: 0x080808, emissive: col, emissiveIntensity: panelGlow, roughness: 0.25 };
    mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    mesh.position.copy(light.position);
    mesh.quaternion.copy(light.quaternion);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    scene.add(mesh);
  }

  return {
    light,
    panel: mesh,
    syncPanel() {
      if (!mesh) return;
      mesh.position.copy(light.position);
      mesh.quaternion.copy(light.quaternion);
    },
    setIntensity(v) {
      light.intensity = v;
      if (mesh) mesh.material.emissiveIntensity = panelGlow * (v / Math.max(1e-4, intensity));
    },
    setColour(c) {
      light.color.set(c);
      if (mesh) mesh.material.emissive.set(c);
    },
    dispose() {
      scene.remove(light);
      if (mesh) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    },
  };
}

/**
 * Generates a crisp procedural gobo / cookie texture (slats, grate, window mullions, or soft radial)
 * for `SpotLight.map` projection without requiring external image files.
 */
export function makeSpotCookieTexture({ kind = 'grate', size = 256 } = {}) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x / (size - 1)) * 2 - 1;
    const v = (y / (size - 1)) * 2 - 1;
    const r = Math.hypot(u, v);
    const disc = Math.max(0, Math.min(1, (1 - r) * 5));
    let mask = 1;
    if (kind === 'grate') {
      const gx = Math.abs(Math.sin(u * Math.PI * 3.5));
      const gy = Math.abs(Math.sin(v * Math.PI * 3.5));
      mask = gx > 0.2 && gy > 0.2 ? 1 : 0.12;
    } else if (kind === 'slats') {
      mask = Math.abs(Math.sin(v * Math.PI * 5)) > 0.35 ? 1 : 0.08;
    } else if (kind === 'window') {
      const bar = Math.abs(u) < 0.07 || Math.abs(v) < 0.07 || Math.abs(u) > 0.86 || Math.abs(v) > 0.86;
      mask = bar ? 0.06 : 1;
    }
    const val = Math.round(disc * mask * 255);
    const i = (y * size + x) * 4;
    data[i] = val; data[i + 1] = val; data[i + 2] = val; data[i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Allocates a fixed pool of `SpotLight`s (the first `shadowCount` cast soft shadows, supporting hero
 * spotlights, flashlights, and gobo projections without runtime shader recompiles).
 */
export function createSpotLightPool(scene, {
  count = 2,
  shadowCount = 1,
  shadowMapSize = 1024,
  shadowBias = -0.0004,
  shadowNormalBias = 0.03,
} = {}) {
  return Array.from({ length: count }, (_, i) => {
    const spot = new THREE.SpotLight(0xffffff, 0, 25, Math.PI / 5, 0.45, 2);
    spot.castShadow = i < shadowCount;
    if (spot.castShadow) {
      spot.shadow.mapSize.set(shadowMapSize, shadowMapSize);
      spot.shadow.bias = shadowBias;
      spot.shadow.normalBias = shadowNormalBias;
      spot.shadow.camera.near = 0.5;
      spot.shadow.camera.far = 35;
      // Pause per-frame shadow-map rendering while the pool slot is idle (intensity 0); one initial
      // update allocates the depth attachment without triggering shader recompiles when activated later.
      spot.shadow.autoUpdate = false;
      spot.shadow.needsUpdate = true;
      enableShadowLayer(spot);
    }
    scene.add(spot, spot.target);
    return spot;
  });
}

/**
 * Smoothly assigns a pool of `SpotLight`s to the highest-priority spot sources near `camera`.
 * Each source: `{ at: Vector3, target: Vector3, colour: Color, strength, reach, angle?, penumbra?, map?, shadow?, gain?: () => number }`.
 * When any source sets `shadow`, sources with `shadow: true` get the pool's castShadow slots first (nearest
 * first) and the rest get the unshadowed slots; without it, the nearest sources take any slot.
 */
export function createSpotLightController({
  pool = [],
  sources = [],
  fade = 0.5,
  context: ctx = defaultContext,
} = {}) {
  const slots = pool.map(() => ({ source: null, w: 0 }));
  const gainOf = (s) => (s.gain ? s.gain() : 1);

  return {
    update(camera, dt = 1 / 60, shareOverride = null) {
      if (!pool.length) return;
      const share = shareOverride != null ? shareOverride : ctx.bakedLight.lamps.value;
      const step = fade > 0 ? Math.min(1, dt / fade) : 1;
      const ranked = sources
        .map((s) => {
          const g = gainOf(s);
          return [g > 0 ? s.at.distanceTo(camera.position) / Math.max(0.1, s.strength * g) : Infinity, s];
        })
        .filter((x) => x[0] < Infinity)
        .sort((x, y) => x[0] - y[0])
        .map((x) => x[1]);
      // Slot groups, each with the sources it wants. Without any `shadow` flag every slot is one group;
      // with flags, shadow-casting sources take the castShadow slots first (nearest first), the rest take
      // the unshadowed slots and spill into castShadow slots no shadowed source wants.
      const groups = [];
      if (sources.some((s) => s.shadow !== undefined)) {
        const lit = slots.filter((_, i) => pool[i].castShadow);
        const plain = slots.filter((_, i) => !pool[i].castShadow);
        const forLit = ranked.filter((s) => s.shadow).slice(0, lit.length);
        const rest = ranked.filter((s) => !forLit.includes(s));
        const forPlain = rest.slice(0, plain.length);
        const spill = rest.slice(plain.length, plain.length + lit.length - forLit.length);
        groups.push([lit, new Set([...forLit, ...spill])], [plain, new Set(forPlain)]);
      } else {
        groups.push([slots, new Set(ranked.slice(0, pool.length))]);
      }
      for (const [group, wanted] of groups) {
        const held = new Set(group.map((sl) => sl.source));
        for (const slot of group) {
          if (slot.source && !wanted.has(slot.source)) {
            slot.w -= step;
            if (slot.w <= 0) { slot.source = null; slot.w = 0; }
          } else if (slot.source) {
            slot.w = Math.min(1, slot.w + step);
          }
        }
        for (const s of wanted) {
          if (held.has(s)) continue;
          const free = group.find((sl) => !sl.source);
          if (free) { free.source = s; free.w = step; }
        }
      }
      pool.forEach((spot, i) => {
        const { source: s, w } = slots[i];
        if (!s) {
          spot.intensity = 0;
          if (spot.castShadow && spot.shadow) spot.shadow.autoUpdate = false;
          return;
        }
        spot.position.copy(s.at);
        spot.target.position.copy(s.target);
        spot.target.updateMatrixWorld();
        spot.color.copy(s.colour);
        const reach = s.reach ?? 25;
        spot.distance = reach;
        spot.angle = s.angle ?? Math.PI / 5;
        spot.penumbra = s.penumbra ?? 0.45;
        if (spot.castShadow && spot.shadow && spot.shadow.camera) {
          const wantFar = Math.max(reach, 5);
          if (Math.abs(spot.shadow.camera.far - wantFar) > 0.25) {
            spot.shadow.camera.far = wantFar;
            spot.shadow.camera.updateProjectionMatrix();
          }
        }
        if (s.map !== undefined && spot.map !== s.map) spot.map = s.map;
        const nextIntensity = s.strength * gainOf(s) * share * w * w * (3 - 2 * w);
        spot.intensity = nextIntensity;
        if (spot.castShadow && spot.shadow) spot.shadow.autoUpdate = nextIntensity > 0.001;
      });
    },
  };
}
