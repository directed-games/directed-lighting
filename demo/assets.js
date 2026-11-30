// Demo asset loader: resolves Poly Haven ids from demo/assets.manifest.json to files fetched by
// `npm run assets` into demo/public/assets/. Loaders are injected so this module imports cleanly in Node.
import * as THREE from 'three/webgpu';

export class AssetMissingError extends Error {
  constructor(id, path) {
    super(`Missing demo asset "${path}". Run \`npm run assets\`.`);
    this.name = 'AssetMissingError';
    this.id = id;
    this.path = path;
  }
}

/** Asset-relative paths for a manifest id. Throws AssetMissingError for an unknown id. */
export function assetPaths(manifest, id) {
  const asset = manifest.assets.find((a) => a.id === id);
  if (!asset) throw new AssetMissingError(id, id);
  const paths = asset.files.map((f) => f.path);
  if (asset.type === 'model') {
    return { type: 'model', gltf: paths.find((p) => p.endsWith('.gltf')) };
  }
  const pick = (part) => paths.find((p) => p.includes(part));
  return { type: 'texture', diff: pick('_diff_'), nor: pick('_nor_gl_'), arm: pick('_arm_') };
}

export function createAssetLoader({ manifest, base = './assets/', gltfLoader, textureLoader }) {
  const load = async (loader, id, path) => {
    try {
      return await loader.loadAsync(base + path);
    } catch (cause) {
      const error = new AssetMissingError(id, path);
      error.cause = cause;
      throw error;
    }
  };

  return {
    async model(id) {
      const { gltf } = assetPaths(manifest, id);
      if (!gltf) throw new AssetMissingError(id, id);
      return (await load(gltfLoader, id, gltf)).scene;
    },
    async textureSet(id, { repeat = 1, anisotropy = 8 } = {}) {
      const paths = assetPaths(manifest, id);
      const read = async (path, colorSpace) => {
        if (!path) throw new AssetMissingError(id, id);
        const t = await load(textureLoader, id, path);
        t.colorSpace = colorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(repeat, repeat);
        t.anisotropy = anisotropy;
        return t;
      };
      const [map, normalMap, armMap] = await Promise.all([
        read(paths.diff, THREE.SRGBColorSpace),
        read(paths.nor, THREE.NoColorSpace),
        read(paths.arm, THREE.NoColorSpace),
      ]);
      return { map, normalMap, armMap };
    },
  };
}
