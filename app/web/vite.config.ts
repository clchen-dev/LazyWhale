import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The LazyWhale server; override with LAZYWHALE_SERVER=http://127.0.0.1:<port>.
const SERVER = process.env['LAZYWHALE_SERVER'] ?? 'http://127.0.0.1:8861';

export default defineConfig({
  // Relative asset URLs: they resolve against <base href> (the proxy prefix, injected by the server) and the module URL.
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 7431,
    strictPort: true,
    proxy: {
      '/api': { target: SERVER, changeOrigin: true },
      '/ws': { target: SERVER, ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The full page, and the desktop pet's window on its own (no router, no board).
    rollupOptions: { input: { main: 'index.html', pet: 'pet.html' } },
    // The terminal (xterm) is the one large chunk and loads only with a task page.
    chunkSizeWarningLimit: 520,
  },
});
