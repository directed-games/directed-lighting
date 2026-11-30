// Feasibility spike: frame time and determinism of the virtual-clock capture.
import { start, stop, openShot } from './lib.mjs';

const out = process.argv[2] || '/tmp/reel-spike';
await start();
try {
  for (const [tag, q] of [['a', { scene: 'fog-monolith', quality: 'high', 'g.ao': 'full-16-samples-temporal' }], ['b', { scene: 'fog-monolith', quality: 'high', 'g.ao': 'full-16-samples-temporal' }], ['c', { scene: 'fog-monolith', quality: 'high', 'g.ao': 'full-16-samples-temporal', 'g.volumetricFog': 'off' }]]) {
    const t0 = Date.now();
    const s = await openShot('/', q);
    const tLoad = Date.now() - t0;
    for (let i = 0; i < 40; i++) await s.tick();
    const tWarm = Date.now() - t0 - tLoad;
    const t1 = Date.now();
    for (let i = 0; i < 30; i++) await s.tick();
    const per = (Date.now() - t1) / 30;
    const t2 = Date.now();
    await s.grab(`${out}/${tag}.jpg`);
    console.log(tag, { load: tLoad, warm40: tWarm, tickMs: per.toFixed(1), grabMs: Date.now() - t2, errors: s.errors });
    await s.close();
  }
} finally {
  await stop();
}
