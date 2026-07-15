import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({
  test: { environment: 'jsdom', globals: true },
  resolve: { alias: { '@': resolve('src/renderer'), '@shared': resolve('src/shared') } },
});
