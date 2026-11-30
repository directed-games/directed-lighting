// Fetch every file in demo/assets.manifest.json into demo/public/assets/ (verified, resumable).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { AssetError, syncAssets } from './lib.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifestPath = `${root}demo/assets.manifest.json`;
const dir = `${root}demo/public/assets`;

try {
	const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
	const { downloaded, skipped } = await syncAssets({
		manifest, dir, log: (p) => console.log(`downloaded ${p}`),
	});
	console.log(`assets: ${downloaded.length} downloaded, ${skipped.length} already present`);
} catch (err) {
	if (err instanceof AssetError) console.error(`assets: ${err.file ? `${err.file}: ` : ''}${err.message}`);
	else console.error(`assets: ${err.message}`);
	process.exit(1);
}
