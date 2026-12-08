import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionsServerOptions } from '@platform/actions/server.js';

const h = vi.hoisted(() => ({
  opts: null as ActionsServerOptions | null,
  exec: vi.fn(async () => ({ exitCode: 0, output: 'UPDATE 1' })),
}));

vi.mock('@platform/actions/server.js', () => ({
  startActionsServer: async (opts: ActionsServerOptions) => {
    h.opts = opts;
    return { url: 'http://127.0.0.1:9', token: 't0k', calls: [], report: () => null, bind: () => {}, close: async () => {} };
  },
}));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }),
  withActiveRepo: (_: unknown, fn: () => unknown) => fn(),
}));
vi.mock('@domains/runtime/services.js', () => ({ appStack: (dir: string) => ({ exec: (...args: unknown[]) => (h.exec as any)(dir, ...args) }) }));

const WORKSHOP = { dir: '/work/pr-12', user: null };

const { startPreviewActions } = await import('../preview-actions.js');

const sql = { name: 'app.exec', input: { service: 'db', command: 'psql -c "update x"', oneOff: false } } as never;

describe("the companion's actions on the preview", () => {
  beforeEach(() => {
    h.exec.mockClear();
  });

  it('allows only app.exec, and gives the agent the way to reach it', async () => {
    // Act
    const { env } = await startPreviewActions(12, WORKSHOP, 'compañero #12');

    // Assert
    expect(h.opts?.scope.allowed).toEqual(['app.exec']);
    expect(env).toMatchObject({ RONIN_ACTIONS_URL: 'http://127.0.0.1:9', RONIN_ACTIONS_TOKEN: 't0k' });
    expect(env.PATH).toMatch(/\/bin:/);
  });

  it('runs the command on the stack of the workshop, where the preview runs', async () => {
    // Arrange
    await startPreviewActions(12, WORKSHOP, 'compañero #12');

    // Act
    const result = await h.opts!.execute(sql);

    // Assert
    expect(result).toEqual({ exitCode: 0, output: 'UPDATE 1' });
    expect(h.exec).toHaveBeenCalledWith('/work/pr-12', 'db', 'psql -c "update x"', false, undefined);
  });

  it('refuses anything but app.exec', async () => {
    // Arrange
    await startPreviewActions(12, WORKSHOP, 'compañero #12');

    // Act
    const run = h.opts!.execute({ name: 'git.push', input: {} } as never);

    // Assert
    await expect(run).rejects.toThrow(/solo app.exec/);
    expect(h.exec).not.toHaveBeenCalled();
  });
});
