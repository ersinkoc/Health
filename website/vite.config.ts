import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'path';
import { copyFileSync } from 'fs';

// GitHub Pages serves 404.html for unknown paths: make it the SPA entry so
// deep links (e.g. /docs/probes) load the app instead of a 404 page.
const spaFallback = () => ({
  name: 'spa-fallback',
  closeBundle() {
    copyFileSync(resolve(__dirname, 'dist/index.html'), resolve(__dirname, 'dist/404.html'));
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), spaFallback()],
  base: '/',
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          codeshine: ['@oxog/codeshine'],
        },
      },
    },
  },
});
