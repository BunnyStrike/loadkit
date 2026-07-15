import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()] },
  // Force CJS output (matches main's default) so the built file is named
  // `index.js`, matching the path `src/main/index.ts` loads the preload
  // from. With `"type": "module"` in package.json, electron-vite's default
  // preload output format is ESM (`index.mjs`), which silently mismatches
  // that hardcoded path.
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].js' } } },
  },
  renderer: {
    resolve: { alias: { '@': resolve('src/renderer'), '@shared': resolve('src/shared') } },
    plugins: [react()],
  },
});
