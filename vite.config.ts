import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Build produce un único index.html autocontenido (se abre con doble clic,
// se empaqueta en Electron o se publica tal cual).
export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile()],
  build: { outDir: 'dist', target: 'es2022' },
});
