// Randomized and scriptable weather controller blending cloud cover, fog density, and sky hue.

export const WEATHER = {
  kinds: {
    haze: { cover: 0.46, cloudy: 1.0, murk: 1.0, blue: 0.0 },
    light: { cover: 0.3, cloudy: 0.75, murk: 0.75, blue: 0.25 },
    clear: { cover: 0.0, cloudy: 0.0, murk: 0.6, blue: 0.3 },
    blue: { cover: 0.14, cloudy: 0.55, murk: 0.42, blue: 1.0 },
  },
  weights: { haze: 0.35, light: 0.25, clear: 0.2, blue: 0.2 },
  every: 8, // game hours between random shifts
  blend: 1.5, // game hours to blend between states
};

const KEYS = ['cover', 'cloudy', 'murk', 'blue'];

export function createWeather({ sky, query = null, hold = null, config = WEATHER, rng = Math.random } = {}) {
  const W = config, u = sky.uniforms;
  const asked = query && query.get('weather');
  const pinned = W.kinds[asked] ? asked : (W.kinds[hold] ? hold : null);
  const draw = (not) => {
    const names = Object.keys(W.kinds).filter((n) => n !== not);
    const total = names.reduce((s, n) => s + (W.weights[n] ?? 1), 0);
    let x = rng() * total;
    for (const n of names) { x -= (W.weights[n] ?? 1); if (x <= 0) return n; }
    return names[names.length - 1];
  };

  let from = pinned || draw(null), to = from, mixed = 1, since = 0, last = null;
  const apply = () => {
    const a = W.kinds[from], b = W.kinds[to], t = mixed * mixed * (3 - 2 * mixed);
    for (const k of KEYS) u[k].value = a[k] + (b[k] - a[k]) * t;
  };
  apply();

  return {
    get name() { return mixed < 1 ? `${from} → ${to}` : to; },
    kinds: Object.keys(W.kinds),
    set(name, { refreshEnv = true } = {}) {
      if (!W.kinds[name]) throw new Error(`weather: no kind "${name}" (one of ${Object.keys(W.kinds).join(', ')})`);
      from = to = name;
      mixed = 1;
      since = 0;
      apply();
      if (refreshEnv && sky.environment) sky.environment(true);
    },
    update(hour) {
      const step = last === null ? 0 : ((hour - last) % 24 + 24) % 24;
      last = hour;
      if (!step || step > 6) return;
      if (mixed < 1) { mixed = Math.min(1, mixed + step / W.blend); apply(); return; }
      if (pinned) return;
      since += step;
      if (since >= W.every) { since = 0; from = to; to = draw(from); mixed = 0; }
    },
  };
}
