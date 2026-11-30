// Historical scouting script, written against the retired Cathedral scene; it will not reproduce (scene: 'cathedral' now resolves to The Room).
// Round 2: god rays aimed at the sun, shadow quality where shadows carry detail, DOF with a tight focal
// range, AO + contact as one "Shadows & occlusion" read.
const HQ = { quality: 'high', scale: '1', 'g.ao': 'full-16-samples-temporal' };
const C = [];

// Orient toward the sun from `pos`, yaw offset (deg) and pitch bias, so the sun sits behind occluders.
const faceSun = (api, a) => {
  const d = api.sky.sunDir.clone();
  const yaw = (a.yaw || 0) * Math.PI / 180;
  const x = d.x * Math.cos(yaw) - d.z * Math.sin(yaw);
  const z = d.x * Math.sin(yaw) + d.z * Math.cos(yaw);
  const p = api.camera.position;
  api.controls.target.set(p.x + x * 20, p.y + (d.y + (a.pitch ?? -0.05)) * 20, p.z + z * 20);
  api.controls.update();
};

for (const [scene, pos, hours] of [
  ['cathedral', [0.0, 1.8, 6.0], [8.2, 9.4, 16.2, 17.2]],
  ['cathedral', [-2.0, 1.6, -4.0], [8.2, 16.8]],
  ['fog-monolith', [-6.0, 1.8, 9.0], [17.2, 17.9]],
  ['field-glb', [-6.0, 1.3, 6.0], [17.6, 18.2]],
]) {
  for (const h of hours) {
    C.push({
      name: `godrays-${scene}-${pos[2]}-${h}`,
      A: { ...HQ, scene, 'g.godrays': 'off' },
      B: { ...HQ, scene, 'g.godrays': 'screen-space-shafts' },
      cam: { pos, target: [0, 2, 0], fov: 40 },
      hour: h,
      setup: faceSun,
    });
  }
}

const shadowA = { 'g.shadowMap': '1024', 'g.cascades': 'one-map', 'g.shadowFar': '300-m', 'g.contact': 'off', 'g.ao': 'off' };
const shadowB = { 'g.shadowMap': '4096', 'g.cascades': 'three-cascades', 'g.contact': 'full-resolution', 'g.ao': 'full-16-samples-temporal' };
C.push({ name: 'shadows-field-tree', A: { ...HQ, scene: 'field-glb', ...shadowA }, B: { ...HQ, scene: 'field-glb', ...shadowB }, cam: { pos: [3.5, 1.6, 4.5], target: [-1.0, 0.6, -1.0], fov: 38 }, hour: 16.0 });
C.push({ name: 'shadows-cath-morning', A: { ...HQ, scene: 'cathedral', ...shadowA }, B: { ...HQ, scene: 'cathedral', ...shadowB }, cam: { pos: [-3.0, 2.4, 6.0], target: [1.0, 0.2, -2.0], fov: 38 }, hour: 9.0 });
C.push({ name: 'shadows-cath-oculus', A: { ...HQ, scene: 'cathedral', ...shadowA }, B: { ...HQ, scene: 'cathedral', ...shadowB }, cam: { pos: [-2.4, 1.7, -5.2], target: [0.5, 0.6, -11.5], fov: 38 }, hour: 12.5 });
C.push({ name: 'shadows-gallery', A: { ...HQ, scene: 'gallery', ...shadowA }, B: { ...HQ, scene: 'gallery', ...shadowB }, cam: { pos: [-2.8, 1.4, 3.0], target: [-1.6, 0.4, -1.0], fov: 38 }, hour: 15.5 });

for (const [name, cam, focus, range] of [
  ['dof-crate-tight', { pos: [-2.0, 1.15, 6.2], target: [-3.0, 0.75, 3.2], fov: 30 }, 3.2, 1.2],
  ['dof-vista-tight', { pos: [-2.4, 1.0, 5.6], target: [-0.2, 1.7, -8.0], fov: 34 }, 2.6, 1.5],
  ['dof-bollard', { pos: [2.0, 0.8, 1.8], target: [3.3, 0.5, -0.5], fov: 30 }, 2.6, 1.2],
]) {
  C.push({
    name,
    A: { ...HQ, scene: 'neon-alley', 'g.dof': 'off' },
    B: { ...HQ, scene: 'neon-alley', 'g.dof': 'on' },
    cam,
    hour: 0.4,
    setup: (api, a) => {
      const d = api.scene.getObjectByName('alley-drone');
      if (d) d.visible = false;
      if (api.post.dof) { api.post.dof.focusDistance.value = a.focus; api.post.dof.focalLength.value = a.range; api.post.dof.bokehScale.value = 3; }
    },
    focus, range,
  });
}

export default C;
