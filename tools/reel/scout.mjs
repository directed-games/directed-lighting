// Location scout: every scene camera at several hours, for picking reel plates.
// node tools/reel/scout.mjs <outDir> [scene ...]
import { start, stop, openShot } from './lib.mjs';
import { SCENES } from '../../demo/scenes/index.js';

const out = process.argv[2];
const only = process.argv.slice(3);
const HOURS = [6.4, 17.6, 21.2];

await start();
try {
  for (const sc of SCENES.filter((s) => !only.length || only.includes(s.id))) {
    const s = await openShot('/', { scene: sc.id, quality: 'high', 'g.ao': 'full-16-samples-temporal' });
    for (let i = 0; i < 20; i++) await s.tick();
    for (const [cid, cam] of Object.entries(sc.cameras)) {
      for (const h of [sc.defaultHour, ...HOURS]) {
        await s.run((api, a) => {
          api.controls.enableDamping = false;
          api.camera.position.set(...a.cam.pos);
          api.controls.target.set(...a.cam.target);
          api.controls.update();
          api.daylight.setHour(a.h);
        }, { cam, h });
        for (let i = 0; i < 24; i++) await s.tick();
        await s.grab(`${out}/${sc.id}__${cid}__${String(h).replace('.', '_')}.jpg`);
      }
    }
    if (s.errors.length) console.log(sc.id, 'errors:', s.errors.slice(0, 3));
    await s.close();
    console.log('scouted', sc.id);
  }
} finally {
  await stop();
}
