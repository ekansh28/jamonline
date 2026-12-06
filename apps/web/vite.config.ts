import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
    // Same isolation headers as the production server: SharedArrayBuffer for the audio engine.
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
  build: { target: 'es2022', sourcemap: true, modulePreload: { polyfill: false } },
});
