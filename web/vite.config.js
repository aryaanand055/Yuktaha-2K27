import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Keep small files as files, so the site can refuse inline data.
  build: { assetsInlineLimit: 0 },
  ssr: { noExternal: true },
  server: { proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } } },
  preview: { proxy: { '/api': 'http://127.0.0.1:3000' } },
});
