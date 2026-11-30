// Pinned demo asset manifest: validation, verified sync, and the ASSETS.md rendering.
// Node only (not shipped in the package; the demo fetches into demo/public/assets/).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const ASSET_HOST = 'dl.polyhaven.org';

export class AssetError extends Error {
	constructor(message, file) {
		super(message);
		this.name = 'AssetError';
		this.file = file;
	}
}

const md5Of = (buf) => createHash('md5').update(buf).digest('hex');

function pathProblem(p) {
	if (typeof p !== 'string' || !p) return 'path must be a non-empty string';
	if (p.startsWith('/') || p.includes('\\') || p.includes('\0') || /^[a-zA-Z]:/.test(p)) return 'path must be relative';
	if (p.split('/').some((s) => s === '..' || s === '.' || s === '')) return 'path must not contain ., .. or empty segments';
	return null;
}

function urlProblem(u) {
	let url;
	try { url = new URL(u); } catch { return 'url is not a valid URL'; }
	if (url.protocol !== 'https:' || url.hostname !== ASSET_HOST || url.username || url.password || url.port) {
		return `url must be https://${ASSET_HOST}/...`;
	}
	return null;
}

/** @returns {string[]} one message per problem; empty when the manifest is valid. */
export function validateManifest(manifest) {
	const errors = [];
	if (!manifest || typeof manifest !== 'object') return ['manifest must be an object'];
	if (manifest.version !== 1) errors.push('manifest.version must be 1');
	if (!Array.isArray(manifest.assets)) return [...errors, 'manifest.assets must be an array'];
	const seen = new Set();
	for (const asset of manifest.assets) {
		const where = `asset ${asset?.id}`;
		if (!asset || typeof asset.id !== 'string' || !/^[A-Za-z0-9_]+$/.test(asset.id)) errors.push(`${where}: id must match [A-Za-z0-9_]+`);
		if (!['model', 'texture'].includes(asset?.type)) errors.push(`${where}: type must be model or texture`);
		if (!Array.isArray(asset?.files) || !asset.files.length) { errors.push(`${where}: files must be a non-empty array`); continue; }
		for (const f of asset.files) {
			const label = `${where} file ${f?.path}`;
			const problems = [
				pathProblem(f?.path),
				urlProblem(f?.url),
				Number.isInteger(f?.size) && f.size >= 0 ? null : 'size must be a non-negative integer',
				typeof f?.md5 === 'string' && /^[0-9a-f]{32}$/.test(f.md5) ? null : 'md5 must be 32 lowercase hex characters',
				seen.has(f?.path) ? 'duplicate path' : null,
			].filter(Boolean);
			seen.add(f?.path);
			for (const p of problems) errors.push(`${label}: ${p}`);
		}
	}
	return errors;
}

async function isComplete(file, entry) {
	try {
		const s = await stat(file);
		if (s.size !== entry.size) return false;
		return md5Of(await readFile(file)) === entry.md5;
	} catch {
		return false;
	}
}

/**
 * Make `dir` hold every file in the manifest. Existing files that match size and MD5
 * are left alone and cause no network call. Downloads land in `<file>.part` and are
 * renamed into place only after size and MD5 match. Each request is aborted after
 * `timeoutMs`; a stale file at the final path is removed before it is re-downloaded.
 */
export async function syncAssets({ manifest, dir, fetchImpl = fetch, log = () => {}, timeoutMs = 60_000 }) {
	const errors = validateManifest(manifest);
	if (errors.length) throw new AssetError(`Invalid asset manifest:\n  ${errors.join('\n  ')}`, null);
	const downloaded = [];
	const skipped = [];
	for (const asset of manifest.assets) {
		for (const entry of asset.files) {
			const final = join(dir, ...entry.path.split('/'));
			if (await isComplete(final, entry)) { skipped.push(entry.path); continue; }
			const part = `${final}.part`;
			try {
				// A stale or wrong file must not survive a failed re-download.
				await rm(final, { force: true });
				const res = await fetchImpl(entry.url, { signal: AbortSignal.timeout(timeoutMs) });
				if (!res.ok) throw new AssetError(`${entry.path}: request failed (HTTP ${res.status})`, entry.path);
				const buf = Buffer.from(await res.arrayBuffer());
				if (buf.length !== entry.size) throw new AssetError(`${entry.path}: size ${buf.length}, manifest says ${entry.size}`, entry.path);
				if (md5Of(buf) !== entry.md5) throw new AssetError(`${entry.path}: MD5 does not match the manifest`, entry.path);
				await mkdir(dirname(final), { recursive: true });
				await writeFile(part, buf);
				await rename(part, final);
			} catch (err) {
				await rm(part, { force: true });
				if (err instanceof AssetError) throw err;
				const why = err.name === 'TimeoutError' || err.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : err.message;
				throw new AssetError(`${entry.path}: ${why}`, entry.path);
			}
			downloaded.push(entry.path);
			log(entry.path);
		}
	}
	return { downloaded, skipped };
}

function formatBytes(n) {
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`;
}

/** The text of demo/ASSETS.md for a manifest. */
export function manifestToMarkdown(manifest) {
	const rows = manifest.assets.map((a) => {
		const bytes = a.files.reduce((s, f) => s + f.size, 0);
		return `| ${a.id} | ${a.type} | ${a.resolution} | ${formatBytes(bytes)} | [polyhaven.com/a/${a.id}](https://polyhaven.com/a/${a.id}) |`;
	});
	const total = manifest.assets.flatMap((a) => a.files).reduce((s, f) => s + f.size, 0);
	return [
		'# Demo assets',
		'',
		`Fetched from ${manifest.source} (licence ${manifest.licence}) by \`npm run assets\` into the gitignored \`demo/public/assets/\`. Generated from \`demo/assets.manifest.json\`; do not edit by hand.`,
		'',
		'| Asset | Type | Resolution | Size | Source |',
		'| --- | --- | --- | --- | --- |',
		...rows,
		'',
		`Total: ${formatBytes(total)}`,
		'',
	].join('\n');
}
