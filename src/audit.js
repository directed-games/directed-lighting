// One-call render setup and frame-stats audit snapshot for regression checks and performance profiling.
import * as THREE from 'three/webgpu';
import { POST, GRADE_NAMES } from './post.js';
import { defaultContext } from './context.js';

const TONE = {
  [THREE.NoToneMapping]: 'none',
  [THREE.ACESFilmicToneMapping]: 'ACES filmic',
  [THREE.AgXToneMapping]: 'AgX',
  [THREE.NeutralToneMapping]: 'neutral',
  [THREE.ReinhardToneMapping]: 'Reinhard',
};

const round = (v, n = 3) => (typeof v === 'number' ? +v.toFixed(n) : v);

export function createAudit({
  renderer,
  scene,
  camera,
  quality = {},
  name = 'custom',
  settingsChanged = [],
  upscale = { scale: 1, fsr: false },
  post = null,
  daylight = null,
  weather = null,
  sky = null,
  backend = 'webgpu',
  limits = null,
  postConfig = POST,
  gradeNames = GRADE_NAMES,
  context: ctx = defaultContext,
} = {}) {
  return function audit() {
    const device = renderer.backend && renderer.backend.device;
    const info = device && device.adapterInfo;
    const lights = {};
    scene.traverse((o) => {
      if (o.isLight && o.visible) {
        const k = o.type;
        lights[k] = lights[k] || { count: 0, castShadow: 0 };
        lights[k].count++;
        if (o.castShadow) lights[k].castShadow++;
      }
    });
    const sun = sky && sky.sun, r = renderer.info;
    const grades = Object.fromEntries(gradeNames.map((g, i) => [g, round(ctx.hourly.grades.value.getComponent(i))]));
    return {
      at: new Date().toISOString(),
      three: THREE.REVISION,
      backend,
      gpu: info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null,
      limits: limits || null,
      canvas: {
        width: renderer.domElement.width,
        height: renderer.domElement.height,
        pixelRatio: round(renderer.getPixelRatio()),
        renderScale: upscale.scale,
        fsr: !!upscale.fsr,
        sharpness: post ? round(post.sharpness.value) : null,
      },
      preset: name,
      changed: settingsChanged,
      picture: {
        toneMapping: TONE[renderer.toneMapping] || renderer.toneMapping,
        exposure: round(renderer.toneMappingExposure),
        exposureGain: daylight ? round(daylight.exposure) : 1,
        outputColorSpace: renderer.outputColorSpace,
        grade: { amount: post ? round(post.gradeAmount.value) : 0, mix: grades },
        vignette: postConfig.vignette,
        fog: quality.fog && sky ? { density: round(sky.uniforms.density.value, 5) } : false,
      },
      time: { hour: daylight ? round(daylight.hour, 2) : null, weather: weather && weather.name },
      lights,
      sunShadow: sun ? {
        castShadow: sun.castShadow,
        mapSize: sun.shadow.mapSize.x,
        cascades: quality.cascades || 1,
        split: quality.shadowSplit || null,
        far: quality.shadowFar || null,
        reach: quality.shadowReach,
        bias: sun.shadow.bias,
        normalBias: sun.shadow.normalBias,
      } : null,
      post: {
        aa: quality.aa || 'none',
        msaa: !!quality.msaa,
        ao: quality.ao || false,
        contact: quality.contact || false,
        bloom: quality.bloom ? {
          strength: round(ctx.hourly.bloom.value),
          gain: round(ctx.hourly.bloomGain.value),
          radius: postConfig.bloom.radius,
          threshold: postConfig.bloom.threshold,
        } : false,
        reflect: quality.reflect || false,
        motionBlur: quality.motionBlur ? postConfig.motionBlur : false,
        grain: quality.grain ? postConfig.grain : false,
      },
      surfaces: {
        anisotropy: quality.anisotropy,
        textures: quality.textures,
        parallax: quality.parallax,
        tilingBreak: !!quality.tilingBreak,
        skySpecular: quality.skySpecular !== false,
        wind: !!quality.wind,
      },
      camera: { fov: round(camera.fov, 2), near: camera.near, far: camera.far, at: camera.position.toArray().map((v) => round(v, 2)) },
      lastFrame: { drawCalls: r.render.drawCalls, triangles: r.render.triangles, textures: r.memory.textures, geometries: r.memory.geometries },
    };
  };
}
