// Probes: which scenes validate at each quality preset, and the drop-in page with the kit off and on.
import { start, stop, openShot } from './lib.mjs';
import { SCENES } from '../../demo/scenes/index.js';

const out = process.argv[2];
await start();
try {
  for (const sc of SCENES) {
    for (const quality of ['low', 'medium', 'high', 'ultra']) {
      const s = await openShot('/', { scene: sc.id, quality });
      for (let i = 0; i < 30; i++) await s.tick();
      const samplerErr = s.errors.find((e) => /samplers/.test(e));
      console.log(sc.id.padEnd(14), quality.padEnd(7), s.errors.length ? `ERRORS ${s.errors.length} ${samplerErr ? samplerErr.slice(0, 110) : s.errors[0].slice(0, 110)}` : 'ok');
      await s.close();
    }
  }
  const d = await openShot('/dropin.html', {}, { ready: '__dropin' });
  for (let i = 0; i < 40; i++) await d.tick();
  await d.grab(`${out}/dropin-on.jpg`);
  await d.run((api) => api.rig.setEnabled(false));
  for (let i = 0; i < 10; i++) await d.tick();
  await d.grab(`${out}/dropin-off.jpg`);
  console.log('dropin errors', d.errors.slice(0, 3));
} finally {
  await stop();
}
