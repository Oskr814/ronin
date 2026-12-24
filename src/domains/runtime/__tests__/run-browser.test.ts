import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDefinition } from '../types.js';

const config = vi.hoisted(() => ({ chromiumPath: undefined as string | undefined }));
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ browserMcp: (args: string[]) => ({ command: 'playwright-mcp', args }) }) }));

const { mcpServer } = await import('../run-browser.js');

const app = { viewports: { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844, isMobile: true } } } as AppDefinition;
const argsOf = () => mcpServer(app, 'desktop', '/auth/Admin.json', '/salida', ['http://127.0.0.1:3000']).args;

describe('mcpServer', () => {
  beforeEach(() => {
    config.chromiumPath = undefined;
  });

  it("opens the image's Chromium when it names one", () => {
    config.chromiumPath = '/usr/lib/chromium/chromium';

    const args = argsOf();

    expect(args.slice(0, 4)).toEqual(['--browser', 'chromium', '--executable-path', '/usr/lib/chromium/chromium']);
  });

  it("leaves it to Playwright's own without one", () => {
    const args = argsOf();

    expect(args.slice(0, 3)).toEqual(['--browser', 'chromium', '--headless']);
    expect(args).not.toContain('--executable-path');
  });
});
