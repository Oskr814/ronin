import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionsServerOptions } from '@platform/actions/server.js';

const h = vi.hoisted(() => ({
  opts: null as ActionsServerOptions | null,
  exec: vi.fn(async () => ({ exitCode: 0, output: 'UPDATE 1' })),
  createIssue: vi.fn(async () => ({ number: 40, url: 'https://github.com/northwind/shoppingcart/issues/40' })),
  delegate: vi.fn(async () => true),
  linear: vi.fn(async () => {}),
}));

vi.mock('@platform/actions/server.js', () => ({
  startActionsServer: async (opts: ActionsServerOptions) => {
    h.opts = opts;
    return { url: 'http://127.0.0.1:9', token: 't0k', calls: [], report: () => null, bind: () => {}, close: async () => {} };
  },
}));
vi.mock('@platform/actions/executors.js', () => ({ createIssue: h.createIssue }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }),
  withActiveRepo: (_: unknown, fn: () => unknown) => fn(),
}));
vi.mock('@platform/linear/linear-assign.js', () => ({ queueLinearAssignment: h.linear }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@domains/model/tracker-work.js', () => ({ delegateRepoIssue: h.delegate }));
vi.mock('@domains/runtime/services.js', () => ({ appStack: (dir: string) => ({ exec: (...args: unknown[]) => (h.exec as any)(dir, ...args) }) }));

const found = vi.hoisted(() => ({
  findIssues: vi.fn(async () => ({ tracker: 'linear', issues: [{ issue: 'ENG-7', title: 'Redondeo', state: 'Backlog', url: 'u' }] })),
}));
vi.mock('@platform/integrations/registry/find-issues.js', () => found);

const WORKSHOP = { dir: '/work/pr-12', user: null };
const ASKED = { by: 'persona', path: 'src/cart.ts', from: 10, to: 20 };

const { issueFooter, startCompanionActions } = await import('../actions.js');

const sql = { name: 'app.exec', input: { service: 'db', command: 'psql -c "update x"', oneOff: false } } as never;
const issue = (assignRonin = false) => ({ name: 'issue.create', input: { title: 'Carrito: redondeo', body: 'El total redondea mal.', assignRonin } }) as never;
const start = (fromIssue?: () => Promise<number | undefined>) =>
  startCompanionActions({ pr: 12, workshop: WORKSHOP, label: 'compañero #12', ...(fromIssue ? { fromIssue } : {}) });

describe("the companion's actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('allows only issues while it answers, and gives the agent the way to reach it', async () => {
    // Act
    const { env } = await start();

    // Assert
    expect(h.opts?.scope.allowed).toEqual(['issue.create', 'issue.search']);
    expect(env).toMatchObject({ RONIN_ACTIONS_URL: 'http://127.0.0.1:9', RONIN_ACTIONS_TOKEN: 't0k' });
    expect(env.PATH).toMatch(/\/bin:/);
  });

  it('adds app.exec once it edits, on the stack of the workshop, where the preview runs', async () => {
    // Arrange
    const actions = await start();
    actions.allowEditing();

    // Act
    const result = await h.opts!.execute(sql);

    // Assert
    expect(h.opts?.scope.allowed).toEqual(['issue.create', 'issue.search', 'app.exec']);
    expect(result).toEqual({ exitCode: 0, output: 'UPDATE 1' });
    expect(h.exec).toHaveBeenCalledWith('/work/pr-12', 'db', 'psql -c "update x"', false, undefined);
  });

  it('refuses anything else', async () => {
    // Arrange
    await start();

    // Act
    const run = h.opts!.execute({ name: 'git.push', input: {} } as never);

    // Assert
    await expect(run).rejects.toThrow(/solo issue.create/);
    expect(h.exec).not.toHaveBeenCalled();
  });

  it('opens the issue with the footer ronin writes: the PR, the lines and who asked', async () => {
    // Arrange
    const actions = await start();
    actions.asking(ASKED);

    // Act
    const result = await h.opts!.execute(issue());

    // Assert
    expect(result).toEqual({ number: 40, url: 'https://github.com/northwind/shoppingcart/issues/40' });
    expect(h.createIssue).toHaveBeenCalledWith(
      'El total redondea mal.\n\n---\nSurgió en #12, en `src/cart.ts` líneas 10–20, a pedido de `persona` desde el tablero de ronin.',
      'Carrito: redondeo',
    );
    expect(h.delegate).not.toHaveBeenCalled();
  });

  it("looks for one that's there already in the workspace's tracker (#1294)", async () => {
    // Arrange
    await start();

    // Act
    const result = await h.opts!.execute({ name: 'issue.search', input: { query: 'redondeo' } } as never);

    // Assert
    expect(found.findIssues).toHaveBeenCalledWith('northwind/shoppingcart', 'redondeo');
    expect(result).toMatchObject({ tracker: 'linear', issues: [{ issue: 'ENG-7' }] });
  });

  it('refuses an issue when nobody asked for one, as in a presentation', async () => {
    // Arrange
    const actions = await start();
    actions.asking(null);

    // Act
    const run = h.opts!.execute(issue());

    // Assert
    await expect(run).rejects.toThrow(/nadie pidió/);
    expect(h.createIssue).not.toHaveBeenCalled();
  });

  it('opens at most three per question, and counts again with the next one', async () => {
    // Arrange
    const actions = await start();
    actions.asking(ASKED);
    for (let i = 0; i < 3; i++) await h.opts!.execute(issue());

    // Act
    const fourth = h.opts!.execute(issue());
    await expect(fourth).rejects.toThrow(/el máximo/);
    actions.asking({ ...ASKED, by: 'otra' });
    await h.opts!.execute(issue());

    // Assert
    expect(h.createIssue).toHaveBeenCalledTimes(4);
  });

  it('hands it to ronin only when asked, and gives it the Linear project of the PR issue', async () => {
    // Arrange
    const actions = await start(async () => 7);
    actions.asking(ASKED);

    // Act
    await h.opts!.execute(issue(true));

    // Assert
    expect(h.delegate).toHaveBeenCalledWith('northwind/shoppingcart', 40, { by: 'persona' });
    expect(h.linear).toHaveBeenCalledWith({ number: 40, fromIssue: 7 });
  });
});

describe('issueFooter', () => {
  it('says one line, or the whole file, or a request from the preview without a file', () => {
    // Act
    const line = issueFooter(12, { by: 'persona', path: 'src/cart.ts', from: 4, to: 4 });
    const file = issueFooter(12, { by: 'persona', path: 'src/cart.ts', from: null, to: null });
    const page = issueFooter(12, { by: 'persona', path: null, from: null, to: null });

    // Assert
    expect(line).toContain('en `src/cart.ts` línea 4,');
    expect(file).toContain('en `src/cart.ts`, a pedido');
    expect(page).toBe('---\nSurgió en #12, a pedido de `persona` desde el tablero de ronin.');
  });
});
