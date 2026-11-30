// Usage: node tools/assets/add.mjs <polyhaven-id> [--type model|texture]
// Reads api.polyhaven.com/files/<id> once and pins the 1k files into demo/assets.manifest.json.
// Poly Haven's API terms (section 2.4) require a User-Agent naming the software.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { manifestToMarkdown, validateManifest } from './lib.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifestPath = `${root}demo/assets.manifest.json`;
const docPath = `${root}demo/ASSETS.md`;
const RES = '1k';
const UA = 'directed-lighting-asset-tool';

const args = process.argv.slice(2);
const id = args.find((a) => !a.startsWith('--'));
const typeIdx = args.indexOf('--type');
let type = typeIdx >= 0 ? args[typeIdx + 1] : null;
if (!id || !/^[A-Za-z0-9_]+$/.test(id) || (type && !['model', 'texture'].includes(type))) {
	console.error('usage: node tools/assets/add.mjs <id> [--type model|texture]');
	process.exit(2);
}

const res = await fetch(`https://api.polyhaven.com/files/${id}`, { headers: { 'User-Agent': UA } });
if (!res.ok) { console.error(`add: api.polyhaven.com/files/${id} returned HTTP ${res.status}`); process.exit(1); }
const info = await res.json();
if (!type) type = info.gltf ? 'model' : 'texture';

const pick = (e, what) => {
	if (!e?.url) throw new Error(`${id}: no ${what} at ${RES}`);
	return { url: e.url, size: e.size, md5: e.md5 };
};

const files = [];
if (type === 'model') {
	const g = info.gltf?.[RES]?.gltf;
	const main = pick(g, 'gltf');
	files.push({ path: `models/${id}/${id}_${RES}.gltf`, ...main });
	for (const [rel, e] of Object.entries(g.include ?? {})) files.push({ path: `models/${id}/${rel}`, ...pick(e, rel) });
} else {
	for (const [key, tag] of [['Diffuse', 'diff'], ['nor_gl', 'nor_gl'], ['arm', 'arm']]) {
		files.push({ path: `textures/${id}/${id}_${tag}_${RES}.jpg`, ...pick(info[key]?.[RES]?.jpg, key) });
	}
}

let manifest;
try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); } catch {
	manifest = { version: 1, source: 'https://polyhaven.com', licence: 'CC0-1.0', assets: [] };
}
manifest.assets = manifest.assets.filter((a) => a.id !== id);
manifest.assets.push({ id, type, resolution: RES, files });
manifest.assets.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const errors = validateManifest(manifest);
if (errors.length) { console.error(`add: ${errors.join('\n')}`); process.exit(1); }
await writeFile(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`);
await writeFile(docPath, manifestToMarkdown(manifest));
console.log(`added ${id} (${type}, ${files.length} files, ${files.reduce((s, f) => s + f.size, 0)} bytes)`);
