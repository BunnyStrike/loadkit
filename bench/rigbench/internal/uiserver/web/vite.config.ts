import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Build straight into the directory go:embed reads. `make ui` therefore
  // updates the binary's assets with no copy step to forget.
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    // During `pnpm dev` the SPA is served by Vite on another port, so API
    // calls are proxied to the Go server. Without this the browser would
    // send a non-loopback Origin and localCallerOnly would (correctly) 403.
    proxy: { '/api': 'http://127.0.0.1:7777' },
  },
  test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'] },
});
