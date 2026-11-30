import { THE_ROOM_META, buildTheRoomScene } from './theRoom.js';
import { FOG_MONOLITH_META, buildFogMonolithScene } from './fogMonolith.js';
import { NEON_ALLEY_META, buildNeonAlleyScene } from './neonAlley.js';
import { GALLERY_META, buildGalleryScene } from './gallery.js';
import { FIELD_GLB_META, buildFieldGlbScene } from './fieldGlb.js';

export const SCENES = [
  { ...THE_ROOM_META, build: buildTheRoomScene },
  { ...FOG_MONOLITH_META, build: buildFogMonolithScene },
  { ...NEON_ALLEY_META, build: buildNeonAlleyScene },
  { ...GALLERY_META, build: buildGalleryScene },
  { ...FIELD_GLB_META, build: buildFieldGlbScene },
];

export const SCENE_MAP = Object.fromEntries(SCENES.map((s) => [s.id, s]));

export function resolveScene(id) {
  return (id && SCENE_MAP[id]) || SCENES[0];
}
