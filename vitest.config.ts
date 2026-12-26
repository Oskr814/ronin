import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The dates the tests expect are in UTC, as in the CI, wherever they run. The
// workers take it from here; another one can still be asked for with TZ=….
process.env.TZ ??= 'UTC';

export default defineConfig({
  // The @apps/… @domains/… @platform/… @ui/… aliases (#310), as in
  // tsconfig.json: here by hand, because Vite only takes them from there for
  // the files that tsconfig includes, and test/ isn't one of them.
  resolve: {
    alias: [{ find: /^@(apps|domains|platform|ui)\//, replacement: `${fileURLToPath(new URL('./src', import.meta.url))}/$1/` }],
  },
  test: {
    environment: 'node',
    // Node 25 and later bring a localStorage of their own, undefined without a
    // file to keep it in, and it hides jsdom's.
    execArgv: ['--no-experimental-webstorage'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'test/**/*.test.ts'],
    globalSetup: ['./test/global-tmp.ts', './test/global-db.ts'],
    setupFiles: ['./test/setup-env.ts', './test/setup-mail.ts'],
  },
});
