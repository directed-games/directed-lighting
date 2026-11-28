// MRT-masked planar reflections for WebGPU:
// renders a lightweight stand-in scene from a floor-mirrored oblique camera into a half-res MSAA target
// with frustum + scissor culling around reflective spots, then composites before bloom via a per-material
// `userData.reflect` MRT channel (zero extra textures sampled by the reflective ground material).
import * as THREE from 'three/webgpu';
import { texture, uniform, lights, vec2, vec4, float, mix, screenUV, smoothstep, normalize, cameraPosition, positionWorld, positionView } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { defaultContext } from './context.js';

export const REFLECT = {
  scale: 0.5,
  f0: 0.06,
  power: 5,
  spill: 1,
  wet: 0.7,
  day: 0.12,
  fade: [70, 120],
  blur: { spill: 0.0, wet: 0.6 },
  bend: { spill: 0.003, wet: 0.014 },
  silhouette: [0.42, 0.36, 0.3],
  lit: 0.4,
  samples: 4,
  margin: 0.03,
  near: 0.05,
};

const REFLECT_BLUR_MOST = 8;
const REFLECT_BEND_SCALE = 4;

class ReflectOutput extends THREE.Node {
  static get type() { return 'ReflectOutput'; }
  constructor() { super('vec4'); }
  setup(builder) {
    const material = builder.material;
    return (material && material.userData.reflect) || vec4(0, 0, 0, material && material.transparent ? 0 : 1);
  }
}

/** MRT output node reading each material's optional `userData.reflect` vec4. */
export const reflectOutput = () => new ReflectOutput();

/** Blend mode for the `reflect` MRT target (opaque writes overwrite; transparent leaves underlying reflection). */
export function reflectBlend() {
  return new THREE.BlendMode(THREE.NormalBlending);
}

/**
 * Encodes reflection mask (R), mip blur (G), and UV distortion bend (B) for a reflective ground material.
 * Assign the returned node to `material.userData.reflect`.
 */
export function groundReflect({ pool = float(0), wet = float(0), relief = vec4(0.5, 0.5, 1, 1), config = REFLECT, context: ctx = defaultContext }) {
  const R = config;
  const toEye = normalize(cameraPosition.sub(positionWorld));
  const fresnel = float(1).sub(toEye.y.clamp(0, 1)).pow(R.power).mul(1 - R.f0).add(R.f0);
  const near = float(1).sub(smoothstep(R.fade[0], R.fade[1], positionView.z.negate()));
  const night = mix(float(R.day), float(1), ctx.surface.wet.clamp(0, 1));
  const damp = wet.mul(float(1).sub(pool));
  const amount = pool.mul(R.spill).mul(night).add(damp.mul(R.wet));
  const share = pool.div(pool.add(damp).max(1e-4));
  const blur = mix(float(R.blur.wet), float(R.blur.spill), share);
  const bend = relief.g.sub(0.5).mul(mix(float(R.bend.wet), float(R.bend.spill), share));
  return vec4(amount.mul(fresnel).mul(near), blur.div(REFLECT_BLUR_MOST), bend.mul(REFLECT_BEND_SCALE).add(0.5), 1);
}

function bare(geometry, matrix) {
  const src = geometry.attributes.position, nrm = geometry.attributes.normal, n = src.count;
  const xyz = new Float32Array(n * 3), dir = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    xyz[i * 3] = src.getX(i); xyz[i * 3 + 1] = src.getY(i); xyz[i * 3 + 2] = src.getZ(i);
    if (nrm) { dir[i * 3] = nrm.getX(i); dir[i * 3 + 1] = nrm.getY(i); dir[i * 3 + 2] = nrm.getZ(i); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(dir, 3));
  g.setIndex(geometry.index ? geometry.index.clone() : [...Array(n).keys()]);
  return g.applyMatrix4(matrix);
}

export function createReflection({
  renderer,
  camera,
  walls = [],
  props = [],
  glowing = [],
  moving = [],
  keep = () => true,
  lamps = [],
  spots = null,
  plane = 0,
  renderScale = 1,
  quality = {},
  config: configOverrides = null,
  context: ctx = defaultContext,
} = {}) {
  const R = configOverrides ? { ...REFLECT, ...configOverrides } : REFLECT;
  const share = (quality.scale ?? R.scale) * renderScale;
  const target = new THREE.RenderTarget(4, 4, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    samples: R.samples,
    generateMipmaps: !spots,
    minFilter: spots ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  target.texture.name = 'planar-reflection';

  const mirror = new THREE.PerspectiveCamera();
  const shapes = new THREE.Scene();
  const still = (mesh) => {
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    shapes.add(mesh);
    return mesh;
  };

  const tint = uniform(new THREE.Color());
  const lampLight = lamps.length ? lights(lamps) : null;
  const sides = new Map();
  const silhouetteOf = (side) => {
    if (!sides.has(side)) {
      const m = new THREE.MeshLambertNodeMaterial({
        name: 'mirror-silhouette',
        side,
        fog: false,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 8,
      });
      m.colorNode = vec4(...R.silhouette.map((v) => v * R.lit), 1);
      m.emissiveNode = tint;
      if (lampLight) m.lightsNode = lampLight;
      sides.set(side, m);
    }
    return sides.get(side);
  };

  for (const o of walls) {
    if (o.isMesh && !o.isInstancedMesh) {
      const twin = still(new THREE.Mesh(o.geometry, silhouetteOf(o.material.side)));
      twin.matrix.copy(o.matrixWorld);
    }
  }
  const parts = [];
  for (const kind of props) {
    for (const part of kind.levels[kind.levels.length - 1]) {
      for (const matrix of kind.matrices) parts.push(bare(part.geometry, matrix));
    }
  }
  if (parts.length) {
    still(new THREE.Mesh(mergeGeometries(parts), silhouetteOf(THREE.DoubleSide)));
    for (const g of parts) g.dispose();
  }

  const byGlow = new Map();
  for (const o of glowing) {
    if (!o.isMesh || o.isInstancedMesh || !o.visible || !o.material || !o.material.emissiveNode) continue;
    o.updateWorldMatrix(true, false);
    if (!byGlow.has(o.material)) byGlow.set(o.material, []);
    byGlow.get(o.material).push(bare(o.geometry, o.matrixWorld));
  }
  for (const [source, list] of byGlow) {
    const m = new THREE.MeshBasicNodeMaterial({ name: `mirror-${source.name}`, side: source.side, fog: false });
    m.colorNode = vec4(source.emissiveNode, 1);
    still(new THREE.Mesh(mergeGeometries(list), m));
    for (const g of list) g.dispose();
  }

  const followers = [];
  for (const root of moving) {
    if (!root) continue;
    root.traverse((o) => {
      if (!o.isMesh || Array.isArray(o.material) || !keep(o)) return;
      let twin;
      if (o.isSkinnedMesh) {
        twin = new THREE.SkinnedMesh(o.geometry, o.material);
        twin.bind(o.skeleton, o.bindMatrix);
      } else if (o.isInstancedMesh) {
        twin = new THREE.InstancedMesh(o.geometry, o.material, o.instanceMatrix.count);
        twin.instanceMatrix = o.instanceMatrix;
        if (o.morphTexture) twin.morphTexture = o.morphTexture;
      } else {
        twin = new THREE.Mesh(o.geometry, o.material);
      }
      twin.name = o.name;
      twin.renderOrder = o.renderOrder;
      followers.push([o, still(twin)]);
    });
  }
  const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };

  const size = new THREE.Vector2(), eye = new THREE.Vector3(), ahead = new THREE.Vector3(), up = new THREE.Vector3();
  const clip = new THREE.Plane(), clipView = new THREE.Vector4(), q = new THREE.Vector4();
  const black = new THREE.Color(0, 0, 0), before = new THREE.Color();
  const silhouette = new THREE.Color(...R.silhouette), show = uniform(0);

  const state = { on: true, drawn: false };
  const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4(), ball = new THREE.Sphere(), corner = new THREE.Vector4();
  const box = { u0: 0, v0: 0, u1: 1, v1: 1 };

  function inView() {
    box.u0 = box.v0 = 0; box.u1 = box.v1 = 1;
    if (!spots) return true;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
    let any = false, whole = false, u0 = 1, v0 = 1, u1 = 0, v1 = 0;
    for (const s of spots) {
      ball.center.set(s.at[0], plane, s.at[1]);
      ball.radius = s.radius;
      if (ball.center.distanceTo(camera.position) - s.radius > R.fade[1] || !frustum.intersectsSphere(ball)) continue;
      any = true;
      for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        corner.set(s.at[0] + dx * s.radius, plane, s.at[1] + dz * s.radius, 1).applyMatrix4(viewProjection);
        if (corner.w <= camera.near) { whole = true; continue; }
        const u = corner.x / corner.w * 0.5 + 0.5, v = 0.5 - corner.y / corner.w * 0.5;
        u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
      }
    }
    if (any && !whole) {
      box.u0 = Math.max(0, u0 - R.margin);
      box.u1 = Math.min(1, u1 + R.margin);
      box.v0 = Math.max(0, v0 - R.margin);
      box.v1 = Math.min(1, v1 + R.margin);
    }
    return any;
  }

  function update() {
    state.drawn = state.on && inView();
    if (!state.drawn) return;
    renderer.getDrawingBufferSize(size);
    const w = Math.max(4, Math.round(size.x * share)), h = Math.max(4, Math.round(size.y * share));
    if (target.width !== w || target.height !== h) target.setSize(w, h);
    const x0 = Math.floor((1 - box.u1) * w), x1 = Math.ceil((1 - box.u0) * w);
    const y0 = Math.floor(box.v0 * h), y1 = Math.ceil(box.v1 * h);
    target.scissorTest = true;
    target.scissor.set(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));

    camera.updateMatrixWorld();
    eye.setFromMatrixPosition(camera.matrixWorld);
    ahead.set(0, 0, -1).transformDirection(camera.matrixWorld).add(eye);
    up.set(0, 1, 0).transformDirection(camera.matrixWorld);
    mirror.position.set(eye.x, 2 * plane - eye.y, eye.z);
    mirror.up.set(up.x, -up.y, up.z);
    mirror.lookAt(ahead.x, 2 * plane - ahead.y, ahead.z);
    mirror.coordinateSystem = camera.coordinateSystem;
    mirror.fov = camera.fov; mirror.aspect = camera.aspect; mirror.near = camera.near; mirror.far = camera.far;
    mirror.updateProjectionMatrix(); mirror.updateMatrixWorld();

    // Oblique near-plane projection clipped at the reflection plane (WebGPU 0..1 depth).
    clip.set(new THREE.Vector3(0, 1, 0), -(plane + R.near)).applyMatrix4(mirror.matrixWorldInverse);
    clipView.set(clip.normal.x, clip.normal.y, clip.normal.z, clip.constant);
    const p = mirror.projectionMatrix, e = p.elements;
    q.x = (Math.sign(clipView.x) + e[8]) / e[0];
    q.y = (Math.sign(clipView.y) + e[9]) / e[5];
    q.z = -1;
    q.w = (1 + e[10]) / e[14];
    clipView.multiplyScalar(1 / clipView.dot(q));
    e[2] = clipView.x; e[6] = clipView.y; e[10] = clipView.z; e[14] = clipView.w;
    mirror.projectionMatrixInverse.copy(p).invert();

    tint.value.copy(silhouette).multiply(ctx.bakedLight.light.value);
    for (const [o, twin] of followers) {
      twin.visible = shown(o);
      twin.matrix.copy(o.matrixWorld);
      if (o.isInstancedMesh) twin.count = o.count;
    }

    const was = { target: renderer.getRenderTarget(), auto: renderer.autoClear, alpha: renderer.getClearAlpha() };
    renderer.getClearColor(before);
    renderer.setRenderTarget(target);
    renderer.setClearColor(black, 1);
    renderer.autoClear = true;
    renderer.render(shapes, mirror);
    renderer.autoClear = was.auto;
    renderer.setClearColor(before, was.alpha);
    renderer.setRenderTarget(was.target);
  }

  function composite(colour, data) {
    const d = data.sample(screenUV);
    const bend = d.b.sub(0.5).div(REFLECT_BEND_SCALE);
    const at = vec2(float(1).sub(screenUV.x).add(bend.mul(0.25)), screenUV.y.add(bend));
    const image = texture(target.texture, at).level(d.g.mul(REFLECT_BLUR_MOST)).rgb;
    return vec4(mix(colour.rgb.add(image.mul(d.r)), texture(target.texture, vec2(float(1).sub(screenUV.x), screenUV.y)).rgb, show), colour.a);
  }

  return { target, mirror, shapes, state, update, composite, show, dispose() { target.dispose(); } };
}
