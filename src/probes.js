// Progressive LightProbeGrid manager + parallax-corrected local cubemap reflection probes.
import * as THREE from 'three/webgpu';
import { Fn, vec3, positionWorld, cameraPosition, normalWorld, reflect, min, max, texture } from 'three/tsl';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { PROBES } from './sky.js';
import { defaultContext } from './context.js';

/**
 * Convenience helper to instantiate a `LightProbeGrid` positioned at `center` with `size` and `resolution`.
 * Attaches optional per-grid `probeTint` uniform for isolated lighting contexts.
 */
export function createProbeGrid({
  size = [40, 12, 40],
  resolution = [12, 3, 12],
  center = [0, 5.5, 0],
  priority = 0,
  context: ctx = defaultContext,
} = {}) {
  const grid = new LightProbeGrid(size[0], size[1], size[2], resolution[0], resolution[1], resolution[2]);
  grid.position.set(center[0], center[1], center[2]);
  grid.priority = priority;
  grid.userData.probeTint = ctx.probeTint;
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
  const states = grids.filter(Boolean).map((grid) => ({
    grid,
    next: 0,
    total: grid.resolution.x * grid.resolution.y * grid.resolution.z,
  }));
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
    grids: states.map((s) => s.grid),
    step,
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
 * Local parallax-corrected cubemap reflection probe for interiors, corridors, and glossy metallic rooms.
 * Captures a cubemap at `position` via `CubeCamera` and exposes a box-projected reflection TSL node.
 */
export function createReflectionProbe({
  position = [0, 2, 0],
  boxMin = [-10, 0, -10],
  boxMax = [10, 8, 10],
  size = 256,
  near = 0.1,
  far = 200,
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

  function capture(renderer, scene, { hidden = [] } = {}) {
    const visible = hidden.filter((o) => o && o.visible);
    for (const o of visible) o.visible = false;
    cubeCamera.update(renderer, scene);
    for (const o of visible) o.visible = true;
    return renderTarget.texture;
  }

  /** TSL node returning parallax-corrected reflection direction for this probe's bounding box. */
  const boxProjectedDirection = Fn(([worldPos = positionWorld, worldNormal = normalWorld]) => {
    const viewDir = worldPos.sub(cameraPosition).normalize();
    const refl = reflect(viewDir, worldNormal.normalize());
    const invRefl = vec3(1).div(refl.add(vec3(1e-6)));
    const first = vec3(bMax.x, bMax.y, bMax.z).sub(worldPos).mul(invRefl);
    const second = vec3(bMin.x, bMin.y, bMin.z).sub(worldPos).mul(invRefl);
    const furthest = max(first, second);
    const dist = min(min(furthest.x, furthest.y), furthest.z);
    const hitPos = worldPos.add(refl.mul(dist));
    return hitPos.sub(vec3(cubeCamera.position.x, cubeCamera.position.y, cubeCamera.position.z)).normalize();
  });

  /** TSL node sampling this probe's cubemap with box-projected parallax correction and roughness mip level. */
  const sampleReflection = (roughnessNode = null) => {
    const dir = boxProjectedDirection(positionWorld, normalWorld);
    const sample = texture(renderTarget.texture, dir);
    return roughnessNode ? sample.level(roughnessNode.mul(Math.log2(size))) : sample;
  };

  return {
    cubeCamera,
    renderTarget,
    texture: renderTarget.texture,
    boxMin: bMin,
    boxMax: bMax,
    capture,
    boxProjectedDirection,
    sampleReflection,
    dispose() { renderTarget.dispose(); },
  };
}
