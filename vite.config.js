import { defineConfig } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: resolve(root, 'demo'),
  base: './',
  build: {
    target: 'es2022',
    outDir: resolve(root, 'dist-demo'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
    rolldownOptions: {
      onwarn(warning, defaultHandler) {
        if (warning.code === 'NAMESPACE_CONFLICT' && String(warning.message).includes('three-mesh-bvh/src/webgpu/index.js')) return;
        defaultHandler(warning);
      },
    },
  },
  server: {
    fs: { allow: [root] },
  },
  test: {
    root,
    include: ['tests/**/*.test.js'],
  },
});
