import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss()],
  define: { 'import.meta.env.VITE_OFFLINE_DEMO': JSON.stringify('1') },
  build: {
    outDir: resolve(__dirname, 'release/kanshan-offline-web'),
    emptyOutDir: true,
    rollupOptions: {
      input: { index: resolve(__dirname, 'src/renderer/studio.html') },
    },
  },
});
