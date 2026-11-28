// Takes over the game's PointLights and SpotLights: each adopted light is zeroed and drives a slot in a
// fixed kit pool instead, so adding lights never forces shader recompiles. The pool reads the light live,
// so game code that moves, recolours or dims it keeps working.
import * as THREE from 'three/webgpu';
import { createLampPools, createLampPoolController } from './lamps.js';
import { createSpotLightPool, createSpotLightController } from './areaLights.js';

const nameOf = (light) => `${(light && light.type) || typeof light} "${(light && (light.name || light.uuid)) || String(light)}"`;

/** True when `light` and every ancestor are visible and its top ancestor is `scene` (not removed). */
function shown(light, scene) {
  let o = light;
  for (; o.parent; o = o.parent) if (!o.visible) return false;
  return o === scene && o.visible;
}

/**
 * Creates the fixed point and spot pools in `scene` and adopts game lights into them.
 * `caps`: `{ point, spot, spotShadows }` pool sizes (shadowed spots cost one sampler each).
 * `ledger`: every adoption is one entry, so a revert gives the game its lights back.
 * `enabled()`: false while the rig shows the game's own look; lights adopted then wait for reapply.
 * `skips`: array that every skip is pushed onto, cumulatively.
 *
 * While adopted, `light.intensity` reads 0 (so do clone() and toJSON()): game writes land in
 * `light.userData.directedLighting.intensity`. Shadowed spots get the castShadow slots first; a light removed
 * from `scene` goes dark. A spot with a `map` recompiles shaders on adoption and on slot switches between
 * textured and untextured spots (three's light set hash includes the map), so it warns once per such light.
 */
export function createLightAdopter({ scene, ledger, caps, enabled = () => true, skips = [], context } = {}) {
  const point = createLampPools(scene, { point: caps.point }).point;
  const spot = createSpotLightPool(scene, { count: caps.spot, shadowCount: Math.min(caps.spotShadows, caps.spot) });
  const sources = { point: [], spot: [] };
  const lamps = createLampPoolController({ pools: { point }, sources: { point: sources.point }, context });
  const spots = createSpotLightController({ pool: spot, sources: sources.spot, context });
  // light -> { kind, source, entry }
  const adopted = new Map();
  let warnedShadow = false;
  const warnedMap = new WeakSet();

  const makeEntry = (light, state) => ({
    target: light,
    apply() {
      if (state.applied) return;
      state.applied = true;
      const data = light.userData.directedLighting;
      state.createdData = !data;
      state.hadKey = !!data && Object.prototype.hasOwnProperty.call(data, 'intensity');
      state.oldKey = state.hadKey ? data.intensity : undefined;
      const store = data || (light.userData.directedLighting = {});
      store.intensity = light.intensity;
      Object.defineProperty(light, 'intensity', {
        configurable: true,
        enumerable: true,
        get: () => 0,
        set: (v) => { store.intensity = v; },
      });
      state.castShadow = light.castShadow;
      light.castShadow = false;
    },
    revert() {
      if (!state.applied) return;
      state.applied = false;
      const store = light.userData.directedLighting;
      const value = store.intensity;
      delete light.intensity;
      light.intensity = value;
      light.castShadow = state.castShadow;
      if (state.createdData) delete light.userData.directedLighting;
      else if (state.hadKey) store.intensity = state.oldKey;
      else delete store.intensity;
    },
  });

  const makeSource = (light, kind, state) => {
    const at = new THREE.Vector3();
    const aim = new THREE.Vector3();
    const source = {
      get at() { light.updateWorldMatrix(true, false); return light.getWorldPosition(at); },
      get colour() { return light.color; },
      get strength() { return state.applied ? light.userData.directedLighting.intensity : 0; },
      get reach() { return light.distance; },
      // The light's own castShadow from before adoption: shadowed spots get the castShadow pool slots.
      get shadow() { return !!state.castShadow; },
      gain: () => (state.applied && !state.released && shown(light, scene) ? 1 : 0),
    };
    if (kind === 'spot') {
      Object.defineProperties(source, {
        target: { get() { light.target.updateWorldMatrix(true, false); return light.target.getWorldPosition(aim); } },
        angle: { get() { return light.angle; } },
        penumbra: { get() { return light.penumbra; } },
        map: { get() { return light.map; } },
      });
    }
    return source;
  };

  return {
    pools: { point, spot },

    adopt(lights = []) {
      const out = { adopted: [], skipped: [] };
      const full = { point: 0, spot: 0 };
      const unsupported = [];
      const skip = (light, reason) => {
        out.skipped.push({ light, reason });
        skips.push({ light, reason });
      };
      let shadowed = null;
      const textured = [];
      for (const light of lights) {
        if (adopted.has(light)) continue;
        const kind = light && light.isSpotLight ? 'spot' : (light && light.isPointLight ? 'point' : null);
        if (!kind) { skip(light, 'unsupported type'); unsupported.push(light); continue; }
        const capacity = kind === 'point' ? point.length : spot.length;
        if (sources[kind].length >= capacity) { skip(light, 'pool full'); full[kind]++; continue; }
        if (light.castShadow && !shadowed) shadowed = light;
        if (kind === 'spot' && light.map && !warnedMap.has(light)) { warnedMap.add(light); textured.push(light); }
        const state = { applied: false, released: false };
        const entry = makeEntry(light, state);
        const source = makeSource(light, kind, state);
        ledger.add(entry);
        if (!enabled()) entry.revert();
        sources[kind].push(source);
        adopted.set(light, { kind, source, entry, state });
        out.adopted.push(light);
      }
      if (unsupported.length) {
        console.warn(`directed-lighting: adoptLights skipped ${unsupported.map(nameOf).join(', ')} (reason 'unsupported type'). Cause: only PointLight or SpotLight objects can drive the kit's pools. Fix: pass only PointLights and SpotLights to rig.adoptLights and keep other lights as they are.`);
      }
      if (full.point || full.spot) {
        const need = [];
        if (full.point) need.push(`point: ${point.length + full.point}`);
        if (full.spot) need.push(`spot: ${spot.length + full.spot}`);
        console.warn(`directed-lighting: adoptLights skipped ${full.point + full.spot} light(s) (reason 'pool full'). Cause: the kit's fixed pools hold ${point.length} point and ${spot.length} spot light(s) and are already taken. Fix: pass pools: { ${need.join(', ')} } to createDirectedLighting, or release lights you no longer need with rig.releaseLights.`);
      }
      if (shadowed && !warnedShadow) {
        warnedShadow = true;
        console.warn(`directed-lighting: adoptLights turned castShadow off on ${nameOf(shadowed)}, which causes a one-time shader recompile, and adopted point lights lose their shadows. Cause: an adopted light is drawn by the kit's pools; the point pool casts no shadows and only the first pools.spotShadows spot slots do. Fix: keep shadowed point lights unadopted, set castShadow = false on lights before adopting them (or adopt before the first render), and raise pools.spotShadows for shadowed spots.`);
      }
      for (const light of textured) {
        console.warn(`directed-lighting: adoptLights took ${nameOf(light)}, which has a map (cookie texture); the shaders recompile now and each time a pool slot switches between a textured and an untextured spot. Cause: three's light set hash includes the cookie texture of every spot. Fix: give every adopted spot the same map, or keep textured spots unadopted.`);
      }
      return out;
    },

    release(lights = [...adopted.keys()]) {
      for (const light of lights) {
        const rec = adopted.get(light);
        if (!rec) continue;
        rec.entry.revert();
        rec.state.released = true;
        ledger.forget(light);
        const list = sources[rec.kind];
        list.splice(list.indexOf(rec.source), 1);
        adopted.delete(light);
      }
    },

    update(camera, dt) {
      // Adopted lights carry their full intensity: the baked lamp share does not apply.
      lamps.update(camera, dt, 1);
      spots.update(camera, dt, 1);
    },
  };
}
