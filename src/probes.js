// Progressive LightProbeGrid manager (with WebGL 2 LightProbeGridWebGL fallback) +
// parallax-corrected local cubemap reflection probe volumes with multi-probe blending.
import * as THREE from 'three/webgpu';
import { Fn, vec3, float, positionWorld, cameraPosition, normalWorld, reflect, min, max, abs, select, texture, pmremTexture } from 'three/tsl';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { LightProbeGridWebGL } from 'three/addons/lighting/LightProbeGridWebGL.js';
import { PROBES } from './sky.js';
import { defaultContext } from './context.js';
import { hasCompute } from './renderer.js';

/**
 * Convenience helper to instantiate a `LightProbeGrid` (or `LightProbeGridWebGL` when `renderer`
 * runs on the WebGL 2 backend without compute) positioned at `center` with `size` and `resolution`.
 * Attaches optional per-grid `probeTint` uniform for isolated lighting contexts.
 */
export function createProbeGrid({
  size = [40, 12, 40],
  resolution = [12, 3, 12],
  center = [0, 5.5, 0],
  priority = 0,
  renderer = null,
  context: ctx = defaultContext,
} = {}) {
  const useWebGL = renderer && !hasCompute(renderer);
  const GridCtor = useWebGL ? LightProbeGridWebGL : LightProbeGrid;
  const grid = new GridCtor(size[0], size[1], size[2], resolution[0], resolution[1], resolution[2]);
  grid.position.set(center[0], center[1], center[2]);
  grid.priority = priority;
  grid.userData.probeTint = ctx.probeTint;
  grid.userData.webglFallback = !!useWebGL;
  return grid;
}

/**
 * Progressively bakes one or more `LightProbeGrid`s over multiple frames without blocking startup.
 * Automatically hides dynamic objects, resets `bakedLight.light` and `probeTint` to neutral white
 * (and suppresses galaxy emission) during each bake slice so indirect light isn't double-tinted.
 */
export function createProbeManager({
  grids = [],
  renderer,
  scene,
  sky = null,
  getHidden = () => [],
  config = PROBES,
  context: ctx = defaultContext,
} = {}) {
  const C = { ...PROBES, ...config };
  const makeState = (grid) => ({
    grid,
    next: 0,
    total: grid.resolution ? grid.resolution.x * grid.resolution.y * grid.resolution.z : 0,
  });
  const states = grids.filter(Boolean).map(makeState);
  let failed = false;

  function step(count = 24) {
    const state = states.find((s) => s.next < s.total);
    if (!state || failed) return false;
    const grid = state.grid;
    const n = Math.min(count, state.total - state.next);
    const hidden = (getHidden() || []).filter((o) => o && o.visible);
    for (const o of hidden) o.visible = false;

    const savedLight = ctx.bakedLight.light.value.clone();
    if (C.atLightmapLevel) ctx.bakedLight.light.value.setRGB(1, 1, 1);
    const savedGalaxy = sky && sky.uniforms && sky.uniforms.galaxy ? sky.uniforms.galaxy.value : null;
    if (savedGalaxy !== null) sky.uniforms.galaxy.value = 0;
    const savedTint = ctx.probeTint.value.clone();
    ctx.probeTint.value.setRGB(1, 1, 1);

    try {
      grid.bake(renderer, scene, { cubemapSize: C.cubemapSize, near: C.near, far: C.far, start: state.next, count: n });
      state.next += n;
    } catch (error) {
      console.warn('directed-lighting: LightProbeGrid bake failed', error);
      failed = true;
      for (const s of states) scene.remove(s.grid);
    }

    ctx.bakedLight.light.value.copy(savedLight);
    if (savedGalaxy !== null) sky.uniforms.galaxy.value = savedGalaxy;
    ctx.probeTint.value.copy(savedTint);
    for (const o of hidden) o.visible = true;
    return !failed;
  }

  return {
    get grids() { return states.map((s) => s.grid); },
    add(grid) {
      if (!grid || states.some((s) => s.grid === grid)) return;
      failed = false;
      states.push(makeState(grid));
    },
    remove(grid) {
      const idx = states.findIndex((s) => s.grid === grid);
      if (idx >= 0) states.splice(idx, 1);
    },
    step,
    bakeAll(batchSize = 64) {
      let guard = 0;
      while (!failed && states.some((s) => s.next < s.total) && guard++ < 4096) {
        if (!step(batchSize)) break;
      }
      return !failed;
    },
    reset() {
      failed = false;
      for (const s of states) s.next = 0;
    },
    get done() {
      return !states.length || failed || states.every((s) => s.next >= s.total);
    },
    get failed() { return failed; },
    get progress() {
      const total = states.reduce((acc, s) => acc + s.total, 0);
      const next = states.reduce((acc, s) => acc + s.next, 0);
      return total > 0 ? next / total : 1;
    },
  };
}

/**
 * Local parallax-corrected cubemap reflection probe volume for interiors, corridors, and glossy rooms.
 * Captures a cubemap at `position` via `CubeCamera`, optionally prefilters it through r187's
 * cube-target `PMREMGenerator` for physically accurate GGX rough specular mips, and exposes
 * sign-safe box-projected parallax reflection TSL nodes.
 */
export function createReflectionProbe({
  id = 'probe',
  position = [0, 2, 0],
  boxMin = [-10, 0, -10],
  boxMax = [10, 8, 10],
  size = 256,
  near = 0.1,
  far = 200,
  priority = 0,
  blendDistance = 2.0,
  weight = 1.0,
  pmrem = false,
} = {}) {
  const renderTarget = new THREE.CubeRenderTarget(size, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const cubeCamera = new THREE.CubeCamera(near, far, renderTarget);
  cubeCamera.position.set(position[0], position[1], position[2]);
  const bMin = new THREE.Vector3(...boxMin);
  const bMax = new THREE.Vector3(...boxMax);
  let pmremTarget = null;

  function capture(renderer, scene, { hidden = [] } = {}) {
    const visible = hidden.filter((o) => o && o.visible);
    for (const o of visible) o.visible = false;
    cubeCamera.update(renderer, scene);
    for (const o of visible) o.visible = true;
    if (pmrem && renderer) {
      const gen = new THREE.PMREMGenerator(renderer);
      const next = gen.fromCubemap(renderTarget.texture);
      gen.dispose();
      if (pmremTarget) pmremTarget.dispose();
      pmremTarget = next;
      return pmremTarget.texture;
    }
    return renderTarget.texture;
  }

  /** Sign-safe BPCEM parallax-corrected reflection direction for this probe's bounding box. */
  const boxProjectedDirection = Fn(([worldPos = positionWorld, worldNormal = normalWorld]) => {
    const viewDir = worldPos.sub(cameraPosition).normalize();
    const refl = reflect(viewDir, worldNormal.normalize());
    const safeX = select(abs(refl.x).lessThan(1e-5), float(1e-5), refl.x);
    const safeY = select(abs(refl.y).lessThan(1e-5), float(1e-5), refl.y);
    const safeZ = select(abs(refl.z).lessThan(1e-5), float(1e-5), refl.z);
    const invRefl = vec3(1).div(vec3(safeX, safeY, safeZ));
    const first = vec3(bMax.x, bMax.y, bMax.z).sub(worldPos).mul(invRefl);
    const second = vec3(bMin.x, bMin.y, bMin.z).sub(worldPos).mul(invRefl);
    const furthest = max(first, second);
    const dist = min(min(furthest.x, furthest.y), furthest.z);
    const hitPos = worldPos.add(refl.mul(dist));
    return hitPos.sub(vec3(cubeCamera.position.x, cubeCamera.position.y, cubeCamera.position.z)).normalize();
  });

  /** TSL node sampling this probe's cubemap (or PMREM target) with BPCEM parallax and roughness mip. */
  const sampleReflection = (roughnessNode = null) => {
    const dir = boxProjectedDirection(positionWorld, normalWorld);
    if (pmrem && pmremTarget) {
      return pmremTexture(pmremTarget.texture, dir, roughnessNode || float(0));
    }
    const sample = texture(renderTarget.texture, dir);
    return roughnessNode ? sample.level(roughnessNode.mul(Math.log2(size))) : sample;
  };

  return {
    id,
    priority,
    blendDistance,
    weight,
    cubeCamera,
    renderTarget,
    get texture() { return pmremTarget ? pmremTarget.texture : renderTarget.texture; },
    get pmremTexture() { return pmremTarget ? pmremTarget.texture : null; },
    boxMin: bMin,
    boxMax: bMax,
    capture,
    boxProjectedDirection,
    sampleReflection,
    dispose() {
      renderTarget.dispose();
      if (pmremTarget) { pmremTarget.dispose(); pmremTarget = null; }
    },
  };
}

/**
 * Spatial Reflection Probe Volume Manager:
 * Evaluates priority-sorted BPCEM reflection probes against a world position and returns the top-2
 * overlapping local probes with normalized blend weights plus the residual global sky fallback weight.
 */
export function createReflectionProbeManager({ probes = [] } = {}) {
  const list = [...probes].filter(Boolean);
  const sort = () => list.sort((a, b) => (b.priority || 0) - (a.priority || 0));
  sort();

  function weightOf(probe, pos) {
    const fade = Math.max(1e-4, probe.blendDistance ?? 2.0);
    const bMin = probe.boxMin;
    const bMax = probe.boxMax;
    const dx = Math.max(bMin.x - pos.x, 0, pos.x - bMax.x);
    const dy = Math.max(bMin.y - pos.y, 0, pos.y - bMax.y);
    const dz = Math.max(bMin.z - pos.z, 0, pos.z - bMax.z);
    const dist = Math.hypot(dx, dy, dz);
    if (dist >= fade) return 0;
    const t = 1 - dist / fade;
    return t * t * (3 - 2 * t) * Math.max(0, Math.min(1, probe.weight ?? 1));
  }

  /** Evaluates the top-2 overlapping probes at `position` and their blend weights + global fallback. */
  function selectAt(position) {
    const hits = [];
    for (const p of list) {
      const w = weightOf(p, position);
      if (w > 0) hits.push({ probe: p, weight: w });
    }
    const top = hits.slice(0, 2);
    if (!top.length) return { primary: null, secondary: null, primaryWeight: 0, secondaryWeight: 0, fallbackWeight: 1 };
    if (top.length === 1) {
      const w0 = top[0].weight;
      return { primary: top[0].probe, secondary: null, primaryWeight: w0, secondaryWeight: 0, fallbackWeight: Math.max(0, 1 - w0) };
    }
    // Priority-blended top-2: primary takes its full weight; secondary fills remaining local coverage.
    const w0 = top[0].weight;
    const w1 = top[1].weight * (1 - w0);
    const total = Math.min(1, w0 + w1);
    return {
      primary: top[0].probe,
      secondary: top[1].probe,
      primaryWeight: w0,
      secondaryWeight: w1,
      fallbackWeight: Math.max(0, 1 - total),
    };
  }

  return {
    probes: list,
    add(probe) {
      if (!probe) return;
      list.push(probe);
      sort();
    },
    remove(idOrProbe) {
      const idx = list.findIndex((p) => p === idOrProbe || p.id === idOrProbe);
      if (idx >= 0) list.splice(idx, 1);
    },
    selectAt,
    captureAll(renderer, scene, opts) {
      for (const p of list) p.capture(renderer, scene, opts);
    },
    /**
     * Explicit opt-in helper to select and bind the best local reflection probe's texture onto a
     * glossy object's material based on the object's own world position (falls back to `fallbackEnv`).
     * Never called automatically by `createDirectedLighting` on game materials.
     */
    bindObject(object, { fallbackEnv = null, ledger = null } = {}) {
      if (!object || !object.isObject3D) return null;
      const pos = new THREE.Vector3();
      object.getWorldPosition(pos);
      const sel = selectAt(pos);
      const envTex = sel.primary && sel.primaryWeight > 0 ? sel.primary.texture : fallbackEnv;
      object.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m || !('envMap' in m)) continue;
          if (ledger) ledger.set(m, 'envMap', envTex);
          else m.envMap = envTex;
          m.needsUpdate = true;
        }
      });
      return sel;
    },
    dispose() {
      for (const p of list) p.dispose();
      list.length = 0;
    },
  };
}
