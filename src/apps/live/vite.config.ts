import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The chat of a live session (#752): the page that goes in an iframe over a
// preview, built into dist/public/live, which the session's proxy serves
// under /__ronin/ (domains/previews/live-edit/proxy.ts). public/loader.js, the
// script the proxy puts in the app's pages, is copied as it is.
const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  base: '/__ronin/',
  build: {
    outDir: fileURLToPath(new URL('../../../dist/public/live', import.meta.url)),
    emptyOutDir: true,
  },
});
