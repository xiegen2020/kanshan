import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  base: '/',
  plugins: [react(), tailwindcss()],
  define: {
    'import.meta.env.VITE_CLOUD_WEB': JSON.stringify('1'),
  },
  build: {
    outDir: resolve(import.meta.dirname, 'dist/cloud-web'),
    emptyOutDir: true,
    rollupOptions: {
      input: { index: resolve(import.meta.dirname, 'src/renderer/studio.html') },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'vendor-react';
          if (id.includes('node_modules/lucide-react')) return 'vendor-icons';
          if (id.includes('node_modules/react-markdown') || id.includes('node_modules/remark') || id.includes('node_modules/mdast') || id.includes('node_modules/micromark') || id.includes('node_modules/unist') || id.includes('node_modules/hast')) return 'vendor-md';
        },
      },
    },
  },
});
