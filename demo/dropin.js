// A plain game-like scene with the kit dropped in the way a game would add it: ground, two buildings,
// a crate, a ball and one point light, built with plain three.js, then createDirectedLighting on top.
// Uses only the package's public entry (and three itself, as a game would). The render tests in
// tests/render/dropin.test.mjs drive it through window.__dropin.
//
// URL options: far=<camera far plane> (default 2000, three's default), sun=drive|add|none,
// post=kit|node|none (default kit), renderer=kit|plain|bare (default kit: createRenderer(); plain: the
// game's own new THREE.WebGPURenderer() with the settings INTEGRATION.md step 1 gives it; bare: a
// WebGPURenderer with none of them), console-error=1 (logs one console error, for the check command's test).
import * as THREE from 'three/webgpu';
import { pass } from 'three/tsl';
import { createRenderer, createDirectedLighting, queryAdapterLimits } from '../src/index.js';

const params = new URLSearchParams(location.search);
const far = Number(params.get('far') || 2000);
const sun = params.get('sun') || undefined;
const post = params.get('post') || 'kit';
const rendererKind = params.get('renderer') || 'kit';

/** The renderer a game would have: the kit's, its own with INTEGRATION.md's settings, or its own bare one. */
async function makeRenderer() {
  if (rendererKind === 'kit') return (await createRenderer()).renderer;
  if (rendererKind === 'plain') {
    const renderer = new THREE.WebGPURenderer({
      antialias: true,
      powerPreference: 'high-performance',
      requiredLimits: await queryAdapterLimits(undefined, 'high-performance'),
    });
    await renderer.init();
    renderer.shadowMap.enabled = true;
    return renderer;
  }
  const renderer = new THREE.WebGPURenderer({ antialias: true });
  await renderer.init();
  return renderer;
}

try {
  await start();
} catch (err) {
  document.getElementById('status').textContent = `Failed: ${err.message}`;
  throw err;
}

async function start() {
  const renderer = await makeRenderer();
  renderer.setPixelRatio(1);
  renderer.setSize(innerWidth, innerHeight);
  document.body.appendChild(renderer.domElement);

  // The game's scene, as it stood before the kit.
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, far);
  camera.position.set(7, 4, 9);
  camera.lookAt(0, 1, 0);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x8a8a80, roughness: 0.9 }));
  ground.rotation.x = -Math.PI / 2;
  ground.name = 'ground';
  scene.add(ground);

  const buildings = new THREE.Group();
  buildings.name = 'buildings';
  const wall = new THREE.MeshStandardMaterial({ color: 0xb8a48c, roughness: 0.8 });
  const left = new THREE.Mesh(new THREE.BoxGeometry(3, 5, 3), wall);
  left.position.set(-4, 2.5, -3);
  const right = new THREE.Mesh(new THREE.BoxGeometry(3, 7, 3), wall);
  right.position.set(3, 3.5, -5);
  buildings.add(left, right);
  scene.add(buildings);

  const crate = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x9a6a3a, roughness: 0.7 }));
  crate.name = 'crate';
  crate.position.set(0, 0.5, 1);
  scene.add(crate);

  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.6, 32, 16), new THREE.MeshStandardMaterial({ color: 0x3a6ab0, roughness: 0.4 }));
  ball.name = 'ball';
  ball.position.set(-1.8, 0.6, 2);
  scene.add(ball);

  const lamp = new THREE.PointLight(0xffc880, 80);
  lamp.name = 'lamp';
  lamp.position.set(1.5, 1.5, 2.5);
  scene.add(lamp);

  // The kit, added on top.
  const rig = createDirectedLighting(renderer, scene, camera, { debug: true, sun, post });
  rig.addLevel(buildings);
  rig.addActor(crate);

  let pipeline = null;
  if (post === 'node') {
    pipeline = new THREE.RenderPipeline(renderer);
    pipeline.outputColorTransform = false;
    pipeline.outputNode = rig.outputNode(pass(scene, camera));
  }

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  const timer = new THREE.Timer();
  renderer.setAnimationLoop(() => {
    timer.update();
    rig.update(timer.getDelta());
    if (pipeline) pipeline.render();
    else rig.render();
  });

  if (params.get('console-error') === '1') console.error('WebGPU validation error: a console error logged on purpose (console-error=1)');
  if (params.get('other-console-error') === '1') console.error('analytics: failed to send telemetry (other-console-error=1)');

  window.__dropin = {
    rig,
    lamp,
    crate,
    /** Turns the game's point light on or off. */
    setLamp(on) { lamp.visible = !!on; },
    /** Moves the camera and the point it looks at by (x, y, z) from where they started, as a game camera following a player would. */
    moveCamera(x, y, z) {
      camera.position.set(7 + x, 4 + y, 9 + z);
      camera.lookAt(x, 1 + y, z);
    },
    /** Moves the crate along x, as game code would. */
    moveCrate(x) { crate.position.x = x; },
    /** Adds a mirror-like metal box after setup, as a game spawning an object would. */
    addMetalBox() {
      const box = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 1.5), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.15 }));
      box.name = 'metal box';
      box.position.set(2.5, 0.75, 2);
      scene.add(box);
      return box;
    },
  };
}
