import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

const r = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// Static MV3 content scripts are classic scripts, so this entry is built separately as a single IIFE.
export default defineConfig({
  publicDir: false,
  resolve: {
    alias: { '@': r('./src') },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    sourcemap: false,
    lib: {
      entry: r('./src/content/index.ts'),
      name: 'CleanTraceContent',
      formats: ['iife'],
      fileName: () => 'content/index.js',
    },
  },
});
