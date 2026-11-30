// Real-time hybrid GPU BVH ray tracing for WebGPU (`three-mesh-bvh/webgpu`):
// Packs opaque scene meshes into GPU TLAS + BLAS storage buffers (`BVHComputeData`) and exposes
// TSL/WGSL fragment-callable ray-traced soft sun shadows and ray-traced ambient occlusion (RTAO)
// that plug directly into `createPost` via `builtinShadowContext` and `builtinAOContext`.
import * as THREE from 'three/webgpu';
import {
  uniform,
  float,
  vec3,
  mix,
  positionWorld,
  normalWorld,
  screenCoordinate,
  builtinAOContext,
  builtinShadowContext,
} from 'three/tsl';

export const RAYTRACING_DEFAULTS = {
  shadowSamples: 2,
  shadowSoftness: 0.018,
  shadowBias: 0.04,
  shadowMaxDist: 160,
  shadowIntensity: 1.0,
  aoSamples: 4,
  aoRadius: 1.8,
  aoBias: 0.035,
  aoIntensity: 0.65,
};

const DEFAULT_SKIP = new Set(['sky', 'occlusion-proxy', 'shadow-proxy', 'dust', 'contact-shadows']);

function isVisibleChain(obj) {
  for (let p = obj; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/** Collects opaque ray-traceable meshes from a scene or root Object3D. */
export function collectTraceableMeshes(root, { skip = DEFAULT_SKIP, filter = null } = {}) {
  const meshes = [];
  if (!root) return meshes;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh) || o.isSprite || !o.geometry || !o.material) return;
    if (o.isInstancedMesh && o.count === 0) return;
    if (!isVisibleChain(o)) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat) return;
    const name = mat.name || o.name || (o.parent && o.parent.name) || '';
    if (skip.has(name) || skip.has(o.name) || (o.parent && skip.has(o.parent.name))) return;
    if (o.userData && o.userData.trace === false) return;
    if (mat.userData && mat.userData.trace === false) return;
    if (mat.colorWrite === false) return;
    if (mat.transparent && !mat.alphaTest) return;
    if (!o.geometry.attributes || !o.geometry.attributes.position) return;
    if (filter && !filter(o)) return;
    meshes.push(o);
  });
  return meshes;
}

/**
 * Creates a real-time GPU BVH ray-traced lighting controller (`BVHComputeData` + WGSL TSL nodes)
 * for ray-traced soft sun shadows and ray-traced ambient occlusion (RTAO).
 *
 * Lazily imports `three-mesh-bvh/webgpu` so apps that do not call `createRayTracedLighting`
 * do not pull BVH compute shaders into their bundle.
 */
export async function createRayTracedLighting(scene, {
  meshes: explicitMeshes = null,
  skip = DEFAULT_SKIP,
  filter = null,
  shadowSamples = RAYTRACING_DEFAULTS.shadowSamples,
  shadowSoftness = RAYTRACING_DEFAULTS.shadowSoftness,
  shadowBias = RAYTRACING_DEFAULTS.shadowBias,
  shadowMaxDist = RAYTRACING_DEFAULTS.shadowMaxDist,
  shadowIntensity = RAYTRACING_DEFAULTS.shadowIntensity,
  aoSamples = RAYTRACING_DEFAULTS.aoSamples,
  aoRadius = RAYTRACING_DEFAULTS.aoRadius,
  aoBias = RAYTRACING_DEFAULTS.aoBias,
  aoIntensity = RAYTRACING_DEFAULTS.aoIntensity,
  shadowEnabled = true,
  aoEnabled = true,
} = {}) {
  const { BVHComputeData, rayStruct, wgslTagFn } = await import('three-mesh-bvh/webgpu');

  const meshes = explicitMeshes ? [...explicitMeshes] : collectTraceableMeshes(scene, { skip, filter });
  if (!meshes.length) {
    throw new Error('createRayTracedLighting: no traceable meshes found in scene.');
  }

  const bvhData = new BVHComputeData(meshes, {
    attributes: { position: 'vec4f' },
    autogenerateBvh: true,
  });
  bvhData.update();

  const uniforms = {
    sunDir: uniform(new THREE.Vector3(0.4, 0.8, 0.4).normalize()),
    shadowEnabled: uniform(shadowEnabled ? 1 : 0),
    shadowSoftness: uniform(shadowSoftness),
    shadowBias: uniform(shadowBias),
    shadowMaxDist: uniform(shadowMaxDist),
    shadowIntensity: uniform(shadowIntensity),
    aoEnabled: uniform(aoEnabled ? 1 : 0),
    aoRadius: uniform(aoRadius),
    aoBias: uniform(aoBias),
    aoIntensity: uniform(aoIntensity),
    frame: uniform(0),
  };

  const raycastAnyHit = bvhData.fns.raycastAnyHit;
  const sCount = Math.max(1, Math.min(8, Math.round(shadowSamples)));
  const aCount = Math.max(1, Math.min(16, Math.round(aoSamples)));

  const traceSunShadowFn = wgslTagFn/* wgsl */`
    fn dl_traceSunShadow(
      worldPos: vec3f,
      worldNormal: vec3f,
      sunDir: vec3f,
      softness: f32,
      bias: f32,
      maxDist: f32,
      pixelSeed: vec3f,
      enabled: f32
    ) -> f32 {
      if ( enabled < 0.5 ) {
        return 1.0;
      }
      let n = normalize( worldNormal );
      let l = normalize( sunDir );
      let ndl = dot( n, l );
      if ( ndl <= 0.002 ) {
        return 0.0;
      }
      let up = select( vec3f( 1.0, 0.0, 0.0 ), vec3f( 0.0, 1.0, 0.0 ), abs( l.y ) < 0.99 );
      let tangent = normalize( cross( up, l ) );
      let bitangent = cross( l, tangent );
      let origin = worldPos + n * bias;
      var lit = 0.0;
      for ( var i = 0u; i < ${ sCount }u; i = i + 1u ) {
        let fi = f32( i );
        let h1 = fract( sin( dot( pixelSeed.xy + vec2f( fi * 17.3, pixelSeed.z * 7.13 ), vec2f( 12.9898, 78.233 ) ) ) * 43758.5453 );
        let h2 = fract( sin( dot( pixelSeed.xy + vec2f( pixelSeed.z * 11.7, fi * 31.7 ), vec2f( 39.346, 11.135 ) ) ) * 43758.5453 );
        let r = sqrt( h1 ) * softness;
        let phi = h2 * 6.2831853;
        let dir = normalize( l + tangent * ( cos( phi ) * r ) + bitangent * ( sin( phi ) * r ) );
        var ray: ${ rayStruct };
        ray.origin = origin;
        ray.direction = dir;
        ray.maxDist = maxDist;
        if ( ! ${ raycastAnyHit }( ray ) ) {
          lit = lit + 1.0;
        }
      }
      return lit / f32( ${ sCount }u );
    }
  `;

  const traceAOFn = wgslTagFn/* wgsl */`
    fn dl_traceRTAO(
      worldPos: vec3f,
      worldNormal: vec3f,
      radius: f32,
      bias: f32,
      pixelSeed: vec3f,
      enabled: f32
    ) -> f32 {
      if ( enabled < 0.5 ) {
        return 1.0;
      }
      let n = normalize( worldNormal );
      let up = select( vec3f( 1.0, 0.0, 0.0 ), vec3f( 0.0, 1.0, 0.0 ), abs( n.y ) < 0.99 );
      let tangent = normalize( cross( up, n ) );
      let bitangent = cross( n, tangent );
      let origin = worldPos + n * bias;
      var open = 0.0;
      for ( var i = 0u; i < ${ aCount }u; i = i + 1u ) {
        let fi = f32( i );
        let h1 = fract( sin( dot( pixelSeed.xy + vec2f( fi * 23.1, pixelSeed.z * 13.7 ), vec2f( 12.9898, 78.233 ) ) ) * 43758.5453 );
        let h2 = fract( sin( dot( pixelSeed.xy + vec2f( pixelSeed.z * 19.3, fi * 41.9 ), vec2f( 93.989, 67.345 ) ) ) * 43758.5453 );
        let r = sqrt( h1 );
        let phi = h2 * 6.2831853;
        let z = sqrt( max( 0.0, 1.0 - h1 ) );
        let dir = normalize( tangent * ( r * cos( phi ) ) + bitangent * ( r * sin( phi ) ) + n * z );
        var ray: ${ rayStruct };
        ray.origin = origin;
        ray.direction = dir;
        ray.maxDist = radius;
        if ( ! ${ raycastAnyHit }( ray ) ) {
          open = open + 1.0;
        }
      }
      return open / f32( ${ aCount }u );
    }
  `;

  /** Returns a TSL float node `[0, 1]` representing BVH ray-traced soft sun visibility. */
  function shadowNode(wPos = positionWorld, wNorm = normalWorld) {
    const seed = vec3(screenCoordinate.xy, uniforms.frame);
    const vis = traceSunShadowFn(
      wPos,
      wNorm,
      uniforms.sunDir,
      uniforms.shadowSoftness,
      uniforms.shadowBias,
      uniforms.shadowMaxDist,
      seed,
      uniforms.shadowEnabled,
    );
    return mix(float(1), vis, uniforms.shadowIntensity);
  }

  /** Returns a TSL float node `[0, 1]` representing BVH ray-traced hemisphere ambient occlusion. */
  function aoNode(wPos = positionWorld, wNorm = normalWorld) {
    const seed = vec3(screenCoordinate.xy, uniforms.frame);
    const occ = traceAOFn(
      wPos,
      wNorm,
      uniforms.aoRadius,
      uniforms.aoBias,
      seed,
      uniforms.aoEnabled,
    );
    return mix(float(1), occ, uniforms.aoIntensity);
  }

  /**
   * Builds a standalone context node (for `pass.contextNode` or `material.contextNode`) applying BVH
   * ray-traced ambient occlusion and, with `sun`, soft sun shadows. It must not be nested around
   * another context that defines `getAO` or `getShadow`: three merges nested contexts by key and the
   * inner one wins. To combine with GTAO and contact shadows, pass this controller to `createPost`
   * as `raytracing` (or call `post.setRayTracing(controller)`), which multiplies all terms together.
   */
  function createContextNode(options = {}) {
    if ('baseContext' in options) {
      throw new Error('createRayTracedLighting: createContextNode no longer takes baseContext. Cause: three merges nested context nodes by key, so a wrapped context that also defines getAO or getShadow (GTAO, contact shadows) replaces the ray-traced terms instead of combining with them. Fix: pass this controller to createPost as `raytracing`, or call post.setRayTracing(controller) (rig.enableRayTracing does this), which multiplies all terms in one context.');
    }
    const { sun = null } = options;
    let ctxNode = builtinAOContext(aoNode());
    if (sun) {
      ctxNode = builtinShadowContext(shadowNode(), sun, ctxNode);
    }
    return ctxNode;
  }

  let frameCounter = 0;

  return {
    bvhData,
    meshes,
    uniforms,
    shadowNode,
    aoNode,
    createContextNode,
    setShadowEnabled(on) { uniforms.shadowEnabled.value = on ? 1 : 0; },
    setAOEnabled(on) { uniforms.aoEnabled.value = on ? 1 : 0; },
    setShadowSoftness(rad) { uniforms.shadowSoftness.value = Math.max(0, rad); },
    setAORadius(r) { uniforms.aoRadius.value = Math.max(0.05, r); },
    update(sunDir, frameIndex = null) {
      if (sunDir) uniforms.sunDir.value.copy(sunDir).normalize();
      frameCounter = frameIndex != null ? frameIndex : (frameCounter + 1) % 1024;
      uniforms.frame.value = frameCounter;
    },
    updateTransforms() {
      bvhData.updateTransforms();
    },
    rebuild(targetScene = scene) {
      const next = collectTraceableMeshes(targetScene, { skip, filter });
      meshes.length = 0;
      meshes.push(...next);
      bvhData.objects = meshes;
      bvhData.update();
    },
    dispose() {
      bvhData.dispose();
    },
  };
}
