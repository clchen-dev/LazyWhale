import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { toRem } from '../shared/src/size.ts';

// The LazyWhale server; override with LAZYWHALE_SERVER=http://127.0.0.1:<port>.
const SERVER = process.env['LAZYWHALE_SERVER'] ?? 'http://127.0.0.1:8861';

export default defineConfig({
  // Relative asset URLs: they resolve against <base href> (the proxy prefix, injected by the server) and the module URL.
  base: './',
  // Our own stylesheets scale with the window (app/shared/src/size.ts); a package's stay as they are.
  plugins: [react(), { name: 'sizes', enforce: 'pre', transform: (css, id) => (/\.css(\?|$)/.test(id) && !id.includes('node_modules') ? { code: toRem(css), map: null } : null) }],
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
    // The full page, the phone's (src/phone), and the desktop pet's window on its own (no router, no board).
    rollupOptions: { input: { main: 'index.html', phone: 'phone.html', pet: 'pet.html' } },
    // The terminal (xterm) is the one large chunk and loads only with a task page.
    // The page's own script carries the English and the Chinese texts.
    chunkSizeWarningLimit: 1000,
  },
});
