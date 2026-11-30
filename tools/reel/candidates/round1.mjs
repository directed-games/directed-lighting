// Historical scouting script, written against the retired Cathedral scene; it will not reproduce (scene: 'cathedral' now resolves to The Room).
// Round 1: find the frames where GI, AO, ray tracing, shadows, DOF and god rays read.
const HQ = { quality: 'high', scale: '1', 'g.ao': 'full-16-samples-temporal' };
const nave = { pos: [0.0, 2.1, 12.0], target: [0.0, 2.9, -10.0], fov: 40 };
const altar = { pos: [3.2, 1.9, -2.5], target: [0.0, 2.0, -9.8], fov: 36 };
const alleyVista = { pos: [0.4, 1.8, 12.5], target: [0.0, 2.2, -8.0], fov: 34 };
const galleryWide = { pos: [0.5, 3.4, 11.2], target: [0, 1.7, -1.5], fov: 40 };
const fieldStage = { pos: [5.4, 2.4, 6.2], target: [0.0, 1.35, 0.0], fov: 36 };

const pair = (key, off, on) => [{ ...HQ, [key]: off }, { ...HQ, [key]: on }];
const C = [];
const add = (name, scene, key, off, on, cam, hour, extra = {}) => {
  const [A, B] = pair(key, off, on);
  C.push({ name, A: { ...A, scene, ...(extra.A || {}) }, B: { ...B, scene, ...(extra.B || {}) }, cam, hour, setup: extra.setup });
};

// Global illumination
add('gi-nave-day', 'cathedral', 'g.ssgi', 'off', 'denoised', nave, 15.8);
add('gi-altar', 'cathedral', 'g.ssgi', 'off', 'full-resolution', altar, 16.4);
add('gi-alley', 'neon-alley', 'g.ssgi', 'off', 'full-resolution', alleyVista, 0.4);
add('gi-gallery-wide', 'gallery', 'g.ssgi', 'off', 'full-resolution', galleryWide, 11.0);
add('vxgi-nave', 'cathedral', 'g.vxgi', 'off', '128-voxels', nave, 15.8);
add('vxgi-gallery', 'gallery', 'g.vxgi', 'off', '128-voxels', galleryWide, 11.0);

// Ambient occlusion
add('ao-gallery', 'gallery', 'g.ao', 'off', 'full-16-samples-temporal', galleryWide, 11.0);
add('ao-nave', 'cathedral', 'g.ao', 'off', 'full-16-samples-temporal', nave, 20.5);
add('ao-alley', 'neon-alley', 'g.ao', 'off', 'full-16-samples-temporal', alleyVista, 0.4);
add('ao-field', 'field-glb', 'g.ao', 'off', 'full-16-samples-temporal', fieldStage, 12.0);

// Hybrid BVH ray tracing
add('rt-field', 'field-glb', 'g.raytracing', 'off', 'rt-shadows-rtao', fieldStage, 15.6);
add('rt-nave', 'cathedral', 'g.raytracing', 'off', 'rt-shadows-rtao', nave, 15.8);
add('rt-monolith', 'fog-monolith', 'g.raytracing', 'off', 'rt-shadows-rtao', { pos: [9.5, 2.8, 12.8], target: [0.0, 2.5, -1.5], fov: 36 }, 16.0);

// Shadow quality
C.push({
  name: 'shadows-nave',
  A: { ...HQ, scene: 'cathedral', 'g.shadowMap': '1024', 'g.cascades': 'one-map', 'g.shadowFar': '300-m', 'g.contact': 'off' },
  B: { ...HQ, scene: 'cathedral', 'g.shadowMap': '4096', 'g.cascades': 'three-cascades', 'g.contact': 'full-resolution' },
  cam: { pos: [-2.6, 1.6, 6.0], target: [1.0, 0.6, -2.0], fov: 38 },
  hour: 16.4,
});

// Depth of field: near crate in front, neon gate far behind.
C.push({
  name: 'dof-crate',
  A: { ...HQ, scene: 'neon-alley', 'g.dof': 'off' },
  B: { ...HQ, scene: 'neon-alley', 'g.dof': 'on' },
  cam: { pos: [-2.0, 1.15, 5.6], target: [-3.0, 0.9, 3.2], fov: 30 },
  hour: 0.4,
  setup: (api) => { if (api.post.dof) { api.post.dof.focusDistance.value = 2.6; api.post.dof.bokehScale.value = 2.5; } },
});
C.push({
  name: 'dof-vista-near',
  A: { ...HQ, scene: 'neon-alley', 'g.dof': 'off' },
  B: { ...HQ, scene: 'neon-alley', 'g.dof': 'on' },
  cam: { pos: [-1.6, 1.0, 5.4], target: [0.2, 1.8, -8.0], fov: 34 },
  hour: 0.4,
  setup: (api) => { if (api.post.dof) { api.post.dof.focusDistance.value = 2.2; api.post.dof.bokehScale.value = 2.5; } },
});

// God rays (screen-space), sun low behind cathedral openings.
for (const h of [7.2, 8.4, 16.8, 17.6]) {
  C.push({
    name: `godrays-nave-${h}`,
    A: { ...HQ, scene: 'cathedral', 'g.godrays': 'off' },
    B: { ...HQ, scene: 'cathedral', 'g.godrays': 'screen-space-shafts' },
    cam: nave,
    hour: h,
  });
}
C.push({
  name: 'godrays-monolith',
  A: { ...HQ, scene: 'fog-monolith', 'g.godrays': 'off' },
  B: { ...HQ, scene: 'fog-monolith', 'g.godrays': 'screen-space-shafts' },
  cam: { pos: [9.5, 2.8, 12.8], target: [0.0, 2.5, -1.5], fov: 36 },
  hour: 17.6,
});

export default C;
