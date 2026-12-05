import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // three.js (~600 kB) + GSAP/ScrollTrigger (~110 kB) minified; expected for this demo.
    chunkSizeWarningLimit: 900,
  },
});
