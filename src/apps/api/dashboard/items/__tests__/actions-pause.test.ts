import { describe, it, expect, vi, beforeEach } from 'vitest';

// Pausing a work and resuming it (#973): in the model, without a comment, on a work of any tracker.
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@platform/config/config.js', () => ({
  config: { githubLogin: 'ronin-agent' },
  LABEL_AUTO_MERGE: 'ronin:auto-merge',
  LABEL_MANAGED: 'ronin',
  LABEL_DIRECT_ISSUE: 'ronin:issue-fix',
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
const model = vi.hoisted(() => ({ fail: false, writes: [] as string[] }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    pause: async (...args: unknown[]) => {
      if (model.fail) throw new Error('sin el trabajo');
      model.writes.push(['pause', ...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : a))].join(' '));
    },
  }),
}));

const { listActions, runAction } = await import('../actions.js');

const SESSION = { login: 'persona', token: 'gho_user' };
const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x' };
const TRACKER = { connectionId: 'c-jira', kind: 'work' as const, id: 'APP-123' };
const WORK_REF = { kind: 'work' as const, id: 'tienda/APP-123', key: 'APP-123', tracker: TRACKER };
const WORK_DOC = { tracker: 'JIRA', key: 'APP-123', title: '', body: '', url: '', status: 'open' as const, stateName: 'En curso', comments: [] };
const PAUSE = { by: 'persona', at: '2026-12-13T10:00:00Z', reason: 'la slice 3 depende de un cambio a mano' };
const ids = (actions: Array<{ id: string }>) => actions.map((a) => a.id);
const gh = (work: Record<string, unknown>) => ({
  repo: 'northwind/shoppingcart',
  fetchedAt: '',
  blocks: {},
  previews: [],
  openIssues: [],
  prIssue: {},
  issues: [{ id: 'tienda/APP-123', key: 'APP-123', title: '', url: '', status: 'in-progress' as const, slices: [], ...work }],
  prs: [],
});
const detail = { fetchedAt: '', work: WORK_DOC };

beforeEach(() => {
  Object.assign(model, { fail: false, writes: [] });
});

describe('pausing a work: its actions', () => {
  it('offers to pause a work ronin is on, before closing it, with an optional reason', () => {
    const actions = listActions(WORK_REF, gh({}), detail, 'persona');

    expect(ids(actions)).toEqual(['pause-work', 'finish-work', 'discard-work']);
    expect(actions[0]).toMatchObject({ label: 'Pausar', text: { required: false }, preview: '' });
    expect(actions[0].primary).toBeUndefined();
  });

  it("doesn't offer it on a work that didn't start yet", () => {
    const actions = listActions(WORK_REF, gh({ status: 'other' }), detail, 'persona');

    expect(ids(actions)).not.toContain('pause-work');
  });

  it('offers Reanudar first on a paused one, as the main action', () => {
    const actions = listActions(WORK_REF, gh({ paused: PAUSE }), detail, 'persona');

    expect(ids(actions)).toEqual(['resume-work', 'finish-work', 'discard-work']);
    expect(actions[0]).toMatchObject({ label: 'Reanudar', primary: true, help: 'ronin lo retoma en el siguiente tick, donde quedó.' });
  });

  it('keeps Destrabar on a paused and blocked one, after Reanudar and not as the main action', () => {
    const actions = listActions(WORK_REF, gh({ paused: PAUSE, status: 'blocked' }), detail, 'persona');

    expect(ids(actions)).toEqual(['resume-work', 'unblock', 'finish-work', 'discard-work']);
    expect(actions[0].help).toBe('Vuelve al tick, pero sigue bloqueado hasta Destrabar.');
    expect(actions[1]).toMatchObject({ primary: false, help: 'Cierra el bloqueo. Sigue pausado: ronin lo retoma al Reanudar.' });
  });

  it("offers it on a GitHub issue's work, aimed at the issue", () => {
    const github = { ...gh({ number: 844, id: 'northwind/shoppingcart#844', key: 'northwind/shoppingcart#844' }) };

    const actions = listActions({ kind: 'issue', number: 844 }, github, undefined, 'persona');

    expect(actions.find((a) => a.id === 'pause-work')).toMatchObject({ target: 844, preview: '' });
  });
});

describe('pausing a work: running it', () => {
  it('pauses a work of another tracker in the model, with its reason, and resumes it', async () => {
    await runAction(ENTRY, WORK_REF, gh({}), detail, SESSION, 'pause-work', ' la slice 3 depende de un cambio a mano ');

    await runAction(ENTRY, WORK_REF, gh({ paused: PAUSE }), detail, SESSION, 'resume-work');

    expect(model.writes).toEqual([
      `pause ${JSON.stringify(TRACKER)} persona {"reason":"la slice 3 depende de un cambio a mano"}`,
      `pause ${JSON.stringify(TRACKER)} persona null`,
    ]);
  });

  it("pauses a GitHub issue's work by its number, without commenting", async () => {
    const post = vi.fn();
    const github = gh({ number: 844, id: 'northwind/shoppingcart#844', key: 'northwind/shoppingcart#844' });

    const done = await runAction(ENTRY, { kind: 'issue', number: 844 }, github, undefined, SESSION, 'pause-work', '', post);

    expect(done).toEqual({});
    expect(model.writes).toEqual(['pause 844 persona {}']);
    expect(post).not.toHaveBeenCalled();
  });

  it('says so when the model could not pause it', async () => {
    model.fail = true;

    const run = runAction(ENTRY, WORK_REF, gh({}), detail, SESSION, 'pause-work');

    await expect(run).rejects.toThrow('No se pudo pausar APP-123');
  });
});
