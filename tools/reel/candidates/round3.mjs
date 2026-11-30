// Historical scouting script, written against the retired Cathedral scene; it will not reproduce (scene: 'cathedral' now resolves to The Room).
// Round 3: the cumulative "lighting stack" wipe, reflections and film without the drone.
const base = { quality: 'high', scale: '1' };
const stackOff = { 'g.ssgi': 'off', 'g.ao': 'off', 'g.contact': 'off', 'g.shadowMap': '1024', 'g.cascades': 'one-map', 'g.shadowFar': '300-m', 'g.godrays': 'off', 'g.skySpecular': 'off' };
const stackOn = { 'g.ssgi': 'full-resolution', 'g.ao': 'full-16-samples-temporal', 'g.contact': 'full-resolution', 'g.shadowMap': '4096', 'g.cascades': 'three-cascades', 'g.godrays': 'screen-space-shafts', 'g.skySpecular': 'on' };

const hideDrone = (api, a) => {
  const d = api.scene.getObjectByName('alley-drone');
  if (d) d.visible = false;
  if (a.pitch != null) {
    const s = api.sky.sunDir.clone();
    const p = api.camera.position;
    api.controls.target.set(p.x + s.x * 20, p.y + (s.y + a.pitch) * 20, p.z + s.z * 20);
    api.controls.update();
  }
};

const C = [];
const stack = (name, scene, cam, hour, extra = {}) => C.push({
  name, A: { ...base, scene, ...stackOff }, B: { ...base, scene, ...stackOn }, cam, hour, setup: hideDrone, ...extra,
});

stack('stack-cath-sun', 'cathedral', { pos: [0.0, 1.8, 6.0], target: [0, 2, 0], fov: 40 }, 17.2, { pitch: -0.08 });
stack('stack-cath-altar', 'cathedral', { pos: [3.2, 1.9, -2.5], target: [0.0, 2.0, -9.8], fov: 36 }, 17.2);
stack('stack-cath-nave', 'cathedral', { pos: [0.0, 2.1, 11.0], target: [0.0, 2.6, -10.0], fov: 38 }, 17.2);
stack('stack-gallery', 'gallery', { pos: [-3.4, 1.9, 3.6], target: [-2.0, 1.2, -2.5], fov: 36 }, 16.2);
stack('stack-alley', 'neon-alley', { pos: [-1.4, 1.2, 7.4], target: [0.4, 1.6, -6.0], fov: 36 }, 0.4);
stack('stack-field', 'field-glb', { pos: [3.5, 1.6, 4.5], target: [-1.0, 0.8, -1.0], fov: 38 }, 16.0);

C.push({
  name: 'reflect-puddle',
  A: { ...base, scene: 'neon-alley', 'g.ssr': 'off', 'g.reflect': 'off' },
  B: { ...base, scene: 'neon-alley', 'g.ssr': 'stochastic-ggx-denoise', 'g.reflect': 'full-resolution' },
  cam: { pos: [-1.2, 0.55, 6.0], target: [0.4, 1.0, -6.0], fov: 34 }, hour: 0.4, setup: hideDrone,
});
C.push({
  name: 'reflect-puddle-ssr-only',
  A: { ...base, scene: 'neon-alley', 'g.ssr': 'off', 'g.reflect': 'off' },
  B: { ...base, scene: 'neon-alley', 'g.ssr': 'full-resolution', 'g.reflect': 'off' },
  cam: { pos: [-1.2, 0.55, 6.0], target: [0.4, 1.0, -6.0], fov: 34 }, hour: 0.4, setup: hideDrone,
});
C.push({
  name: 'reflect-gallery-chrome',
  A: { ...base, scene: 'gallery', 'g.ssr': 'off', 'g.reflect': 'off' },
  B: { ...base, scene: 'gallery', 'g.ssr': 'full-resolution', 'g.reflect': 'full-resolution' },
  cam: { pos: [5.4, 2.1, 4.0], target: [2.2, 1.0, -1.2], fov: 36 }, hour: 16.2,
});

export default C;
