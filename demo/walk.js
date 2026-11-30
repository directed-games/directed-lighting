// Repeatable sunlit-street-to-dim-room walk harness using only public `directed-lighting` exports.
// Exercises todo.md sections 2 (volumes + diffuse probes + local reflections),
// 3 (GPU pre-tonemap scene exposure metering + camera-cut snap),
// and 4 (per-pass WebGPU timestamp profiler + GPU lighting budget + CPU-spike immunity).
import * as THREE from 'three/webgpu';
import { createRenderer, createDirectedLighting } from '../src/index.js';

const query = new URLSearchParams(location.search);
const status = document.getElementById('status');

function buildStreetAndRoom() {
  const levelRoot = new THREE.Group();
  levelRoot.name = 'street-and-room-level';

  // Sunlit outdoor street slab (z: +4 .. +24)
  const streetMat = new THREE.MeshStandardMaterial({ color: '#d4b48c', roughness: 0.85, metalness: 0 });
  const street = new THREE.Mesh(new THREE.BoxGeometry(28, 0.4, 24), streetMat);
  street.position.set(0, -0.2, 14);
  levelRoot.add(street);

  // Room floor (x: -4..+4, z: -4..+4)
  const floorMat = new THREE.MeshStandardMaterial({ color: '#4a3d34', roughness: 0.78, metalness: 0.05 });
  const floor = new THREE.Mesh(new THREE.BoxGeometry(8.4, 0.4, 8.4), floorMat);
  floor.position.set(0, -0.2, 0);
  levelRoot.add(floor);

  // Dark rear wall (z = -4) for dark-wall -> window exposure test
  const darkWallMat = new THREE.MeshStandardMaterial({ color: '#1b1d24', roughness: 0.92, metalness: 0 });
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(8.4, 4.6, 0.3), darkWallMat);
  backWall.position.set(0, 2.3, -4.15);
  levelRoot.add(backWall);

  // Warm terracotta bounce wall (x = +4) that reflects warm bounce onto the character & metal prop
  const warmWallMat = new THREE.MeshStandardMaterial({ color: '#c45b32', roughness: 0.82, metalness: 0 });
  const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.6, 8.4), warmWallMat);
  rightWall.position.set(4.15, 2.3, 0);
  levelRoot.add(rightWall);

  // Left wall (x = -4) with a tall sunlit window opening (z: -1.4..+1.4, y: 0.8..3.4)
  const sideWallMat = new THREE.MeshStandardMaterial({ color: '#5c524a', roughness: 0.86, metalness: 0 });
  const leftBack = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.6, 2.8), sideWallMat);
  leftBack.position.set(-4.15, 2.3, -2.8);
  const leftFront = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.6, 2.8), sideWallMat);
  leftFront.position.set(-4.15, 2.3, 2.8);
  const leftSill = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.9, 3.0), sideWallMat);
  leftSill.position.set(-4.15, 0.45, 0);
  const leftHeader = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.2, 3.0), sideWallMat);
  leftHeader.position.set(-4.15, 4.0, 0);
  levelRoot.add(leftBack, leftFront, leftSill, leftHeader);

  // Front facade wall (z = +4) with doorway opening (x: -1.3..+1.3, y: 0..3.2)
  const facadeMat = new THREE.MeshStandardMaterial({ color: '#c8a682', roughness: 0.84, metalness: 0 });
  const frontLeft = new THREE.Mesh(new THREE.BoxGeometry(2.85, 4.6, 0.35), facadeMat);
  frontLeft.position.set(-2.725, 2.3, 4.1);
  const frontRight = new THREE.Mesh(new THREE.BoxGeometry(2.85, 4.6, 0.35), facadeMat);
  frontRight.position.set(2.725, 2.3, 4.1);
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(3.0, 1.4, 0.35), facadeMat);
  lintel.position.set(0, 3.9, 4.1);
  levelRoot.add(frontLeft, frontRight, lintel);

  // Solid roof ceiling so outdoor sun doesn't leak straight down into the room
  const ceiling = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.35, 8.8), sideWallMat);
  ceiling.position.set(0, 4.65, 0);
  levelRoot.add(ceiling);

  // Bright sunlit terrace right outside the window (x = -5 .. -20)
  const terrace = new THREE.Mesh(
    new THREE.BoxGeometry(16, 0.4, 24),
    new THREE.MeshStandardMaterial({ color: '#ead6b4', roughness: 0.78, metalness: 0 }),
  );
  terrace.position.set(-12, -0.2, 0);
  levelRoot.add(terrace);

  // Pedestal inside room for the polished metal prop
  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.55, 0.85, 24), sideWallMat);
  pedestal.position.set(1.9, 0.425, -0.6);
  levelRoot.add(pedestal);

  // Polished chrome sphere inside the room (reflects warm interior room)
  const metalMat = new THREE.MeshStandardMaterial({
    name: 'interior-chrome-sphere',
    color: '#ffffff',
    metalness: 1.0,
    roughness: 0.04,
  });
  const metalProp = new THREE.Mesh(new THREE.SphereGeometry(0.55, 32, 24), metalMat);
  metalProp.name = 'interior-metal-prop';
  metalProp.position.set(1.9, 1.42, -0.6);
  levelRoot.add(metalProp);

  // Practical warm interior lamp defining the character's silhouette inside the dim room
  const roomLamp = new THREE.PointLight('#ff9440', 38, 14, 2);
  roomLamp.name = 'room-lamp';
  roomLamp.position.set(0.6, 3.5, -1.4);

  // Glowing lamp shade mesh so reflection probe sees the warm light fixture
  const lampBulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 16, 12),
    new THREE.MeshStandardMaterial({ color: '#fff0d8', emissive: '#ff9440', emissiveIntensity: 8, roughness: 0.2 }),
  );
  lampBulb.position.copy(roomLamp.position);
  levelRoot.add(lampBulb);

  // Character actor (body + skin-tone matte face that picks up doorway/room warm bounce)
  const character = new THREE.Group();
  character.name = 'walking-character';
  const torso = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.32, 0.85, 8, 16),
    new THREE.MeshStandardMaterial({ color: '#4c5b6e', roughness: 0.78, metalness: 0.05 }),
  );
  torso.position.y = 0.85;
  const face = new THREE.Mesh(
    new THREE.SphereGeometry(0.26, 24, 18),
    new THREE.MeshStandardMaterial({ name: 'character-face', color: '#e6c2a8', roughness: 0.82, metalness: 0 }),
  );
  face.name = 'character-face';
  face.position.y = 1.66;
  character.add(torso, face);
  character.position.set(0, 0, 7.5);

  return { levelRoot, metalProp, roomLamp, character, face };
}

const VIEWS = {
  'outdoor-observer': { pos: [0.35, 1.8, 7.8], target: [0.55, 1.45, -0.5] },
  'dark-wall': { pos: [0, 1.65, 0.5], target: [0, 1.65, -4.0] },
  'bright-window': { pos: [-1.6, 1.75, 0], target: [-8.0, 2.25, 0] },
  'outdoor-street': { pos: [0, 1.8, 11.5], target: [-4.0, 1.8, 4.0] },
  'cut-indoors': { pos: [0.2, 1.65, 1.2], target: [0.2, 1.5, -3.8] },
};

async function start() {
  const { renderer, backend, features, tier } = await createRenderer({
    allowWebGL: false,
    timestamps: true,
  });
  const width = +(query.get('w') || 960);
  const height = +(query.get('h') || 600);
  renderer.setSize(width, height, false);
  renderer.setPixelRatio(1);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 1500);
  const { levelRoot, metalProp, roomLamp, character, face } = buildStreetAndRoom();
  scene.add(levelRoot, roomLamp, character);

  const useProbes = query.get('probes') !== '0';
  const useLocalReflect = query.get('localReflect') !== '0';
  const preset = query.get('quality') || 'high';
  const budgetMs = query.has('budget') ? +query.get('budget') : 8.0;

  const rig = createDirectedLighting(renderer, scene, camera, {
    preset,
    hour: 13.5,
    weather: 'clear',
    query,
    debug: true,
    enableAutoExposure: {
      enabled: query.get('meter') !== '0',
      centerWeight: 0.65,
      minGain: 0.25,
      maxGain: 4.0,
      targetLuma: 0.18,
      speedUp: 3.2,
      speedDown: 1.0,
    },
    lightingBudgetMs: budgetMs,
    enableProfiler: true,
    volumes: [
      {
        id: 'dim-room',
        box: [-4, 0, -4, 4, 4.5, 4],
        fade: 1.8,
        priority: 10,
        exposure: 1.0,
        envIntensity: 0.22,
        fogDensityScale: 0.35,
        indirectTint: '#ffd2a6',
        indirectIntensity: 1.35,
      },
    ],
    probes: useProbes
      ? [{ size: [10, 5, 10], resolution: [6, 3, 6], center: [0, 2.2, 0], priority: 5 }]
      : null,
    reflectionProbes: useLocalReflect
      ? [{ id: 'room-probe', position: [0.4, 1.8, -0.4], boxMin: [-4, 0, -4], boxMax: [4, 4.5, 4], size: 128, pmrem: true, priority: 10, blendDistance: 1.5 }]
      : null,
  });

  rig.addActor(character);
  rig.addLevel(levelRoot);

  // Set initial view, warm up pipelines, bake diffuse bounce & capture room reflection probe
  const applyView = (viewName) => {
    const v = VIEWS[viewName] || VIEWS['outdoor-observer'];
    camera.position.set(...v.pos);
    camera.lookAt(...v.target);
    camera.updateMatrixWorld(true);
  };
  applyView(query.get('view') || 'outdoor-observer');

  await rig.prewarm();
  if (useProbes) rig.bakeProbes(64);
  if (useLocalReflect) {
    rig.captureReflectionProbes();
    rig.reflectionProbes.bindObject(metalProp, { fallbackEnv: rig.env });
  }

  let cpuSpikeMs = +(query.get('spike') || 0);
  let walkProgress = 0;
  let walking = query.get('walk') === '1';

  const setView = (name, { cut = false } = {}) => {
    applyView(name);
    if (cut) rig.notifyCameraCut();
  };

  // Busy-wait CPU physics spike simulator (leaves GPU untouched)
  function burnCpu(ms) {
    if (!(ms > 0)) return;
    const end = performance.now() + ms;
    while (performance.now() < end) { /* intentional CPU physics stall */ }
  }

  let lastT = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - lastT) / 1000));
    lastT = now;

    if (cpuSpikeMs > 0) burnCpu(cpuSpikeMs);
    if (walking) {
      walkProgress = Math.min(1, walkProgress + dt * 0.25);
      character.position.z = 7.5 - walkProgress * 8.5;
      camera.position.set(0, 1.65, 10.5 - walkProgress * 10.0);
      camera.lookAt(0.2, 1.5, character.position.z - 2.5);
    }

    rig.update(dt);
    rig.render();
  });

  // Expose helper to project a world point to canvas pixel coordinates for exact readback assertions
  function projectToPixel(object) {
    const p = new THREE.Vector3();
    object.getWorldPosition(p);
    p.project(camera);
    return {
      x: Math.round((p.x * 0.5 + 0.5) * renderer.domElement.width),
      y: Math.round((0.5 - p.y * 0.5) * renderer.domElement.height),
    };
  }

  window.__walkHarness = {
    rig,
    renderer,
    scene,
    camera,
    character,
    face,
    metalProp,
    backend,
    features,
    tier,
    setView,
    setCharacterZ(z) { character.position.z = z; character.updateMatrixWorld(true); },
    setWalking(on) { walking = !!on; if (on) walkProgress = 0; },
    setCpuSpikeMs(ms) { cpuSpikeMs = Math.max(0, +ms || 0); },
    projectToPixel(which) { return projectToPixel(which === 'face' ? face : metalProp); },
    async readExposureAsync() { return rig.autoExposure.readbackAsync(); },
    budgetReport() { return rig.budget ? rig.budget.report({ sceneId: 'street-to-room', preset, quality: rig.quality }) : null; },
  };
  window.__directedLighting = rig;
}

start().catch((err) => {
  console.error(err);
  if (status) status.textContent = `Failed: ${(err && err.message) || err}`;
});
