import { resolve } from 'node:path';
import { copyFileSync, mkdirSync } from 'node:fs';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin({ exclude: ['@novalite/log'] }), {
    name: 'mod-archive-worker',
    closeBundle() {
      mkdirSync('out/main', { recursive: true });
      copyFileSync('src/main/mods/sevenzip-worker.mjs', 'out/main/sevenzip-worker.mjs');
    },
  }] },
  // Force CJS output, emitted with a `.cjs` extension so the file's module
  // system is unambiguous regardless of package.json's `"type": "module"`.
  // Node/Electron classify extensionless-`.js` files by the nearest
  // package.json `type` field — with `"type": "module"` that makes a plain
  // `index.js` ESM, so the built `require('electron')` call would throw
  // "require is not defined in ES module scope" and contextBridge would
  // never run. `.cjs` always forces CommonJS regardless of `type`.
  // `src/main/index.ts` loads this file from `../preload/index.cjs`.
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    resolve: { alias: { '@': resolve('src/renderer'), '@shared': resolve('src/shared') } },
    plugins: [react(), tailwindcss()],
  },
});
