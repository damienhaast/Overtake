import { defineConfig } from 'vite';

// Alles in public/ (modellen, texturen, HDRI's, _headers, manifest) gaat bij `npm run build` ongewijzigd mee
// naar deploy/. De map deploy/ is wat je online zet.
export default defineConfig({
  server: { port: 5173 },
  optimizeDeps: { exclude: ['jolt-physics'] },
  build: {
    outDir: 'deploy',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 6000, // Jolt-WASM zit ingebed in de bundle (~3 MB)
  },
});
