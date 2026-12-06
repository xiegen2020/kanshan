import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(__dirname, 'dist/renderer'),
    emptyOutDir: false,
    rollupOptions: {
      input: {
        pet: resolve(__dirname, 'src/renderer/pet.html'),
        pill: resolve(__dirname, 'src/renderer/pill.html'),
        capture: resolve(__dirname, 'src/renderer/capture.html'),
        call: resolve(__dirname, 'src/renderer/call.html'),
        studio: resolve(__dirname, 'src/renderer/studio.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
