import { join } from 'node:path';
import { checkoutGit } from '@domains/runtime/app.js';
import type { AppDefinition } from '@domains/runtime/types.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';

// The explorer's browsers and checkout: the MCP server of each viewport, the
// origins it may reach, its logins, and the checkout left clean after it.

export function mcpServer(app: AppDefinition, viewport: 'desktop' | 'mobile', storageState: string, outputDir: string, origins: string[]) {
  const vp = app.viewports[viewport];
  return host().browserMcp([
    // The server's default is the Google Chrome channel, which a runner
    // host usually doesn't have: the same Chromium as browser.ts.
    '--browser',
    'chromium',
    ...(config.chromiumPath ? ['--executable-path', config.chromiumPath] : []),
    '--headless',
    '--isolated',
    '--storage-state',
    storageState,
    ...(vp.isMobile ? ['--device', 'iPhone 13', '--viewport-size', `${vp.width}x${vp.height}`] : ['--viewport-size', `${vp.width}x${vp.height}`]),
    '--output-dir',
    outputDir,
    // The explorer's browsers only reach the app and its own services.
    '--allowed-origins',
    origins.join(';'),
  ]);
}

export function originsOf(baseUrl: string, ports: Record<string, Record<string, number>>, named: Record<string, number>): string[] {
  const origins = new Set([new URL(baseUrl).origin]);
  for (const byTarget of Object.values(ports)) for (const port of Object.values(byTarget)) origins.add(`http://127.0.0.1:${port}`);
  for (const port of Object.values(named)) origins.add(`http://127.0.0.1:${port}`);
  return [...origins].flatMap((o) => [o, o.replace('127.0.0.1', 'localhost')]);
}

// The explorer edits code to take its "after" screenshots and is told to
// revert; this makes sure of it, so the next function starts from the base.
// With the agent's user's git, when the checkout is its clone.
export async function ensureCleanCheckout(dir: string, appPath: string): Promise<void> {
  const status = await checkoutGit(dir, ['status', '--porcelain']);
  if (!status.trim()) return;
  log.info(`exploración: el explorador dejó cambios en el checkout, revirtiendo:\n${status.trim()}`);
  await checkoutGit(dir, ['checkout', '--', '.']);
  await checkoutGit(dir, ['clean', '-fd', '--', appPath]);
}

// The browsers' logins, copied into the run's own output dir: the agent's
// browsers read them, and the app's state, where appUp left them, isn't
// theirs.
export async function loginIn(outDir: string, storageState: string, role: string): Promise<string> {
  const copy = join(outDir, 'auth', `${role.replace(/[^\w-]+/g, '_')}.json`);
  await host().fs.mkdir(join(outDir, 'auth'), { recursive: true });
  await host().fs.writeFile(copy, await host().fs.readFile(storageState));
  return copy;
}
