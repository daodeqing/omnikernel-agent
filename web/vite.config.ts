import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:18700',
        changeOrigin: true,
      },
      '/ws': {
        target: 'http://127.0.0.1:18700',
        ws: true,
        changeOrigin: true,
      },
      '/sandbox': {
        target: 'http://127.0.0.1:18700',
        changeOrigin: true,
      },
      '/snapshots': {
        target: 'http://127.0.0.1:18700',
        changeOrigin: true,
      },
      '/healthz': {
        target: 'http://127.0.0.1:18700',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
