import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	validateManifest, syncAssets, manifestToMarkdown, AssetError,
} from '../tools/assets/lib.mjs';

const body = Buffer.from('hello gltf body');
const md5 = (b) => createHash('md5').update(b).digest('hex');

function manifestWith(over = {}) {
	return {
		version: 1, source: 'https://polyhaven.com', licence: 'CC0-1.0',
		assets: [{
			id: 'a', type: 'model', resolution: '1k',
			files: [{
				path: 'models/a/a.gltf',
				url: 'https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/a/a.gltf',
				size: body.length, md5: md5(body), ...over,
			}],
		}],
	};
}

const serving = (b) => vi.fn(async () => ({
	ok: true, status: 200,
	arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
}));

describe('asset manifest', () => {
	let dir;
	let manifest;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'dl-assets-'));
		manifest = manifestWith();
	});

	it('rejects a path that escapes the asset folder', () => {
		expect(validateManifest(manifestWith({ path: '../../src/x.js' }))).toHaveLength(1);
		expect(validateManifest(manifestWith({ path: '/etc/x' }))).toHaveLength(1);
	});
	it('rejects a URL that is not https on dl.polyhaven.org', () => {
		expect(validateManifest(manifestWith({ url: 'https://example.com/a.jpg' }))).toHaveLength(1);
		expect(validateManifest(manifestWith({ url: 'http://dl.polyhaven.org/a.jpg' }))).toHaveLength(1);
	});
	it('rejects a bad md5 or size', () => {
		expect(validateManifest(manifestWith({ md5: 'xyz' }))).toHaveLength(1);
		expect(validateManifest(manifestWith({ size: -1 }))).toHaveLength(1);
	});
	it('throws before fetching or writing when the manifest is invalid', async () => {
		const fetchImpl = vi.fn();
		await expect(syncAssets({ manifest: manifestWith({ path: '../x' }), dir, fetchImpl })).rejects.toThrow(AssetError);
		expect(fetchImpl).not.toHaveBeenCalled();
	});
	it('downloads a missing file and verifies it', async () => {
		const r = await syncAssets({ manifest, dir, fetchImpl: serving(body) });
		expect(r.downloaded).toEqual(['models/a/a.gltf']);
		expect(await readFile(join(dir, 'models/a/a.gltf'))).toEqual(body);
	});
	it('makes no network call when every file is present and correct', async () => {
		await syncAssets({ manifest, dir, fetchImpl: serving(body) });
		const offline = vi.fn(() => { throw new Error('offline'); });
		const r = await syncAssets({ manifest, dir, fetchImpl: offline });
		expect(offline).not.toHaveBeenCalled();
		expect(r.skipped).toEqual(['models/a/a.gltf']);
	});
	it('replaces a truncated file left by an interrupted download', async () => {
		await mkdir(join(dir, 'models/a'), { recursive: true });
		await writeFile(join(dir, 'models/a/a.gltf'), body.subarray(0, 3));
		const r = await syncAssets({ manifest, dir, fetchImpl: serving(body) });
		expect(r.downloaded).toEqual(['models/a/a.gltf']);
		expect(await readFile(join(dir, 'models/a/a.gltf'))).toEqual(body);
	});
	it('replaces a same-size file with the wrong content', async () => {
		await mkdir(join(dir, 'models/a'), { recursive: true });
		await writeFile(join(dir, 'models/a/a.gltf'), Buffer.alloc(body.length, 1));
		const r = await syncAssets({ manifest, dir, fetchImpl: serving(body) });
		expect(r.downloaded).toEqual(['models/a/a.gltf']);
	});
	it('names the file and leaves nothing at its final path when the download does not match', async () => {
		await expect(syncAssets({ manifest, dir, fetchImpl: serving(Buffer.from('wrong')) }))
			.rejects.toMatchObject({ file: 'models/a/a.gltf' });
		await expect(stat(join(dir, 'models/a/a.gltf'))).rejects.toThrow();
		await expect(stat(join(dir, 'models/a/a.gltf.part'))).rejects.toThrow();
	});
	it('removes a stale file when the re-download is also wrong', async () => {
		await mkdir(join(dir, 'models/a'), { recursive: true });
		await writeFile(join(dir, 'models/a/a.gltf'), body.subarray(0, 3));
		await expect(syncAssets({ manifest, dir, fetchImpl: serving(Buffer.from('wrong')) }))
			.rejects.toMatchObject({ file: 'models/a/a.gltf' });
		await expect(stat(join(dir, 'models/a/a.gltf'))).rejects.toThrow();
	});
	it('turns a stalled request into an error naming the file', async () => {
		const stalled = (url, { signal }) => new Promise((_, reject) => {
			signal.addEventListener('abort', () => reject(signal.reason));
		});
		await expect(syncAssets({ manifest, dir, fetchImpl: stalled, timeoutMs: 50 }))
			.rejects.toMatchObject({ file: 'models/a/a.gltf' });
	});
	it('names the file when the request fails', async () => {
		await expect(syncAssets({ manifest, dir, fetchImpl: async () => ({ ok: false, status: 404 }) }))
			.rejects.toMatchObject({ file: 'models/a/a.gltf' });
	});
	it('keeps demo/ASSETS.md in step with the manifest', async () => {
		const committed = JSON.parse(await readFile('demo/assets.manifest.json', 'utf8'));
		expect(await readFile('demo/ASSETS.md', 'utf8')).toBe(manifestToMarkdown(committed));
		expect(validateManifest(committed)).toEqual([]);
	});
	it('keeps The Room within its 60 MB budget', async () => {
		const committed = JSON.parse(await readFile('demo/assets.manifest.json', 'utf8'));
		const bytes = committed.assets.flatMap((a) => a.files).reduce((s, f) => s + f.size, 0);
		expect(bytes).toBeLessThanOrEqual(60e6);
	});
});
