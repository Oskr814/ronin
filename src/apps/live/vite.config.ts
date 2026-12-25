import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The chat of a live session (#752): the page that goes in an iframe over a
// preview, built into dist/public/live, which the session's proxy serves
// under /__ronin/ (domains/previews/live-edit/proxy.ts). public/loader.js, the
// script the proxy puts in the app's pages, is copied as it is. The chat
// draws the conversation with the dashboard's components (#1084), in React.
const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  base: '/__ronin/',
  plugins: [react()],
  // The @apps/… @ui/… aliases, from tsconfig.json.
  resolve: { tsconfigPaths: true },
  build: {
    outDir: fileURLToPath(new URL('../../../dist/public/live', import.meta.url)),
    emptyOutDir: true,
    // The licenses of what goes compiled in it: the image is published (#1381).
    license: { fileName: 'licenses.md' },
  },
});
