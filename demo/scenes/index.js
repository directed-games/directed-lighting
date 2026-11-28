import { FOG_MONOLITH_META, buildFogMonolithScene } from './fogMonolith.js';
import { CATHEDRAL_META, buildCathedralScene } from './cathedralWow.js';
import { NEON_ALLEY_META, buildNeonAlleyScene } from './neonAlley.js';
import { GALLERY_META, buildGalleryScene } from './gallery.js';
import { FIELD_GLB_META, buildFieldGlbScene } from './fieldGlb.js';

export const SCENES = [
  { ...FOG_MONOLITH_META, build: buildFogMonolithScene },
  { ...CATHEDRAL_META, build: buildCathedralScene },
  { ...NEON_ALLEY_META, build: buildNeonAlleyScene },
  { ...GALLERY_META, build: buildGalleryScene },
  { ...FIELD_GLB_META, build: buildFieldGlbScene },
];

export const SCENE_MAP = Object.fromEntries(SCENES.map((s) => [s.id, s]));

export function resolveScene(id) {
  return (id && SCENE_MAP[id]) || SCENES[0];
}
