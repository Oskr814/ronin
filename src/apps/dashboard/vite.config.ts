import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { uiTexts } from './ui-texts.js';
import { withoutElk } from './without-elk.js';

// The dashboard (#65): index.html, which Vite fills in with the JS it
// builds, public/ as is (app.css, theme.js, the fonts), and src/ (the shell
// and its pages, in React since #235). The JS goes into assets/, each file
// named by its content's hash: dashboard-<hash>.js, what opens the
// dashboard, and the pages it loads when they're first shown
// (shell/lazy.ts, #504). Everything the first one needs goes in it ($initial),
// so opening it waits for no other file. All of it into
// dist/public/dashboard, which the server serves (apps/api/http/static.ts).
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), withoutElk(), uiTexts(['src', '../../ui', '../api'].map((dir) => fileURLToPath(new URL(dir, import.meta.url))))],
  // The @apps/… @domains/… @platform/… @ui/… aliases, from tsconfig.json (#310).
  resolve: { tsconfigPaths: true },
  build: {
    outDir: fileURLToPath(new URL('../../../dist/public/dashboard', import.meta.url)),
    emptyOutDir: true,
    // The licenses of what goes compiled in it: the image is published (#1381).
    license: { fileName: 'licenses.md' },
    // What opens the dashboard is bigger than Vite's 500 KB; its budget is
    // 250 KB gzip (docs/PERFORMANCE.md, pnpm perf --bundle).
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/dashboard-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        codeSplitting: { groups: [{ name: 'dashboard', tags: ['$initial'] }] },
      },
    },
  },
});
