import { beforeEach, describe, expect, it, vi } from 'vitest';

// The dashboard's actions in personal mode (#503): what needs a server is
// left out. Delegating is as in every mode (B5c).
const calls = vi.hoisted(() => [] as string[]);
const model = vi.hoisted(() => ({ fail: false }));
// Whether its work had ended is read from the database (resume.pg.test.ts).
vi.mock('@domains/model/resume.js', () => ({
  delegateWork: async (_db: unknown, writes: { delegate: (...args: unknown[]) => Promise<void> }, _repo: string, target: unknown, by: string, opts: object) =>
    writes.delegate(target, by, ...(Object.keys(opts).length ? [opts] : [])),
}));
vi.mock('@platform/config/config.js', () => ({
  config: { githubLogin: 'ana', mode: 'personal' },
}));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    delegate: async (issue: number, by: string) => {
      if (model.fail) throw new Error('no está en el modelo');
      calls.push(`delegate #${issue} ${by}`);
    },
  }),
}));
vi.mock('@domains/model/tracker-work.js', () => ({ adoptRepoIssue: async (_db: unknown, _repo: string, issue: number) => calls.push(`adopt #${issue}`) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));

const { ActionError } = await import('../actions.js');
const { listActions, runAction } = await import('./listed.js');

const ENTRY = { productRepo: 'contoso/contoso', productRepoPath: '/tmp/contoso' };
const SESSION = { login: 'ana', token: 'gho_del_dev' };
const APPS = ['webapp'];
const pr = {
  number: 849,
  title: '',
  url: '',
  author: 'ana',
  isDraft: false,
  headRefName: 'ronin/844/slice-1',
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
};
const gh = (over: Record<string, unknown> = {}) => ({
  repo: ENTRY.productRepo,
  fetchedAt: '',
  blocks: {},
  previews: [],
  openIssues: [],
  prIssue: {},
  issues: [],
  prs: [pr],
  ...over,
});
const unmanaged = gh({ openIssues: [{ number: 901, title: 'El total', url: '' }] });
const ids = (actions: Array<{ id: string }>) => actions.map((a) => a.id);

beforeEach(() => {
  calls.length = 0;
  model.fail = false;
});

describe('the actions in personal mode', () => {
  it('offers to delegate an issue to ronin, and what needs no server', () => {
    const actions = listActions({ kind: 'issue', number: 901 }, unmanaged, undefined, 'ana', APPS);

    expect(actions[0]).toMatchObject({ id: 'assign', label: 'Delegar', primary: true });
    expect(ids(actions)).toEqual(['assign', 'spike', 'close-issue']);
  });

  it('offers a preview on a PR, on the machine itself (#596), and leaves out auto-merge: the dev merges it', () => {
    const actions = listActions({ kind: 'pr', number: 849 }, gh(), undefined, 'ana', APPS);

    expect(ids(actions)).toEqual(['resolve-conflicts', 'preview']);
  });

  it('offers to take down a preview that is up', () => {
    const actions = listActions(
      { kind: 'pr', number: 849 },
      gh({ previews: [{ prNumber: 849, appName: 'webapp', url: 'http://preview.localhost:20000' }] }),
      undefined,
      'ana',
      APPS,
    );

    expect(ids(actions)).toContain('preview-stop');
  });

  it('delegates: the context as the dev, the issue into the model, and its work ready', async () => {
    const post = vi.fn(async () => ({ id: 1, url: 'https://github.com/contoso/contoso/issues/901#issuecomment-1' }));
    const wake = vi.fn(async () => {});

    await runAction(
      ENTRY,
      { kind: 'issue', number: 901 },
      unmanaged,
      undefined,
      SESSION,
      'assign',
      'Falla sin pedidos',
      post,
      APPS,
      undefined,
      undefined,
      wake,
    );

    expect(post).toHaveBeenCalledWith('ana', 'contoso/contoso', 901, 'Falla sin pedidos', 'issue');
    expect(calls).toEqual(['adopt #901', 'delegate #901 ana']);
    expect(wake).toHaveBeenCalledWith('contoso/contoso', ['issue-901'], ['assign', 'issues']);
  });

  it('says so when the model could not take it', async () => {
    model.fail = true;

    const delegating = runAction(ENTRY, { kind: 'issue', number: 901 }, unmanaged, undefined, SESSION, 'assign');

    await expect(delegating).rejects.toBeInstanceOf(ActionError);
  });
});
