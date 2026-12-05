import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // three.js alone is ~600 kB minified (~165 kB gzip); that's expected for this demo.
    chunkSizeWarningLimit: 800,
  },
});
