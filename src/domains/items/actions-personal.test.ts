import { beforeEach, describe, expect, it, vi } from 'vitest';

// The dashboard's actions in personal mode (#503): ronin's account is the
// dev's, so an issue is delegated in ronin instead of assigned on GitHub.
const calls = vi.hoisted(() => [] as string[]);
const model = vi.hoisted(() => ({ fail: false }));
vi.mock('@platform/config/config.js', () => ({
  config: { githubLogin: 'ana', mode: 'personal' },
  LABEL_AUTO_MERGE: 'ronin:auto-merge',
  LABEL_MANAGED: 'ronin',
  LABEL_DIRECT_ISSUE: 'ronin:issue-fix',
}));
vi.mock('@platform/github/github.js', () => ({
  addIssueLabel: async (issue: number, label: string) => calls.push(`label #${issue} ${label}`),
}));
vi.mock('@domains/model/run.js', () => ({
  runModelImport: async (_db: unknown, opts: { repo: string; adopt?: number[] }) => calls.push(`import ${opts.repo} ${opts.adopt?.join(',') ?? 'todo'}`),
}));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    state: async (issue: number, label: string) => {
      if (model.fail) throw new Error('no está en el modelo');
      calls.push(`state #${issue} ${label}`);
    },
  }),
}));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));

const { listActions, runAction, ActionError } = await import('./actions.js');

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
const unmanaged = gh({ openIssues: [{ number: 901, title: 'El total', url: '', labels: [] }] });
const ids = (actions: Array<{ id: string }>) => actions.map((a) => a.id);

beforeEach(() => {
  calls.length = 0;
  model.fail = false;
});

describe('the actions in personal mode', () => {
  it('offers to delegate an issue to ronin, and what needs no server', () => {
    const actions = listActions({ kind: 'issue', number: 901 }, unmanaged, undefined, 'ana', APPS);

    expect(actions[0]).toMatchObject({ id: 'assign', label: 'Delegar a ronin', primary: true });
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
      undefined,
      wake,
    );

    expect(post).toHaveBeenCalledWith('gho_del_dev', 'contoso/contoso', 901, 'Falla sin pedidos');
    expect(calls).toEqual(['label #901 ronin', 'label #901 ronin:issue-fix', 'import contoso/contoso 901', 'state #901 ready']);
    expect(wake).toHaveBeenCalledWith('contoso/contoso', ['issue-901'], ['assign', 'issues']);
  });

  it('says so when the model could not take it', async () => {
    model.fail = true;

    const delegating = runAction(ENTRY, { kind: 'issue', number: 901 }, unmanaged, undefined, SESSION, 'assign');

    await expect(delegating).rejects.toBeInstanceOf(ActionError);
  });
});
