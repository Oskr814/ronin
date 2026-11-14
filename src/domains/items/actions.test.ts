import { describe, it, expect, vi, beforeEach } from 'vitest';

const setIssueState = vi.fn();
vi.mock('@platform/github/github.js', () => ({ setIssueState: (...args: unknown[]) => setIssueState(...args) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent' }, LABEL_AUTO_MERGE: 'ronin:auto-merge', LABEL_MANAGED: 'ronin' }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
// The double write (#501): off unless a test says the labels are the model's reflection.
const model = vi.hoisted(() => ({ reflect: false, written: true, writes: [] as string[] }));
vi.mock('@domains/model/double-write.js', () => ({
  doubleWrite: () => ({
    get reflects() {
      return model.reflect;
    },
    unblock: async (...args: unknown[]) => (model.writes.push(['unblock', ...args].join(' ')), model.reflect && model.written),
    state: async (...args: unknown[]) => (model.writes.push(['state', ...args].join(' ')), model.reflect && model.written),
  }),
}));

const { listActions, actionComment, runAction, runComment, ActionError } = await import('./actions.js');

const SESSION = { login: 'oskr814', token: 'gho_user' };
const post = vi.fn();
const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const pr = (number: number) => ({
  number,
  title: '',
  url: '',
  author: 'ronin-agent',
  isDraft: false,
  headRefName: 'ronin/844/slice-1',
  baseRefName: 'develop',
  reviewDecision: '' as const,
  checks: [],
});
const gh = (over: Record<string, unknown> = {}) => ({
  repo: 'acme/product',
  fetchedAt: '',
  blocks: {},
  previews: [],
  openIssues: [],
  prIssue: {},
  issues: [{ number: 844, title: '', url: '', status: 'blocked' as const, direct: false, slices: [] }],
  prs: [pr(849)],
  ...over,
});
const discussion = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: '',
  body: '',
  author: '',
  createdAt: '',
  url: '',
  state: 'OPEN',
  labels: [],
  comments: [],
  ...extra,
});
const NEW_REF = { kind: 'issue' as const, number: 901 };
const unmanaged = (labels: string[] = []) => gh({ openIssues: [{ number: 901, title: '', url: '', labels }] });
const assign = vi.fn();
const close = vi.fn();
const APPS = ['webapp', 'backoffice'];
const PR_REF = { kind: 'pr' as const, number: 849, issue: 844 };
const ids = (actions: Array<{ id: string }>) => actions.map((a) => a.id);

beforeEach(() => {
  setIssueState.mockReset();
  Object.assign(model, { reflect: false, written: true, writes: [] });
  assign.mockReset().mockResolvedValue({ url: 'https://github.com/acme/product/issues/901' });
  close.mockReset().mockResolvedValue({ url: 'https://github.com/acme/product/issues/844' });
  post.mockReset().mockResolvedValue({ id: 77, url: 'https://github.com/acme/product/pull/849#issuecomment-77' });
});

describe('listActions', () => {
  it("offers a PR's commands, resolving conflicts first when it has them", () => {
    const actions = listActions(PR_REF, gh(), { fetchedAt: '', pr: discussion(849, { mergeable: 'CONFLICTING' }) }, 'Oskr814');
    expect(ids(actions)).toEqual(['resolve-conflicts', 'preview', 'auto-merge-on']);
    expect(actions[0]).toMatchObject({ primary: true, target: 849 });
  });

  it('offers the apps for a preview when there are several, picking the one up or the only one the PR changes', () => {
    const PATHS = { webapp: 'apps/webapp', backoffice: 'apps/backoffice' };
    const changes = (files: string[]) => ({ fetchedAt: '', pr: discussion(849, { files }) });
    const of = (actions: Array<{ id: string }>) => actions.find((a) => a.id === 'preview');
    expect(of(listActions(PR_REF, gh(), changes(['apps/backoffice/src/a.tsx', 'packages/ui/b.tsx']), 'Oskr814', APPS, PATHS))).toMatchObject({
      apps: APPS,
      app: 'backoffice',
      appNote: 'la que cambia el PR',
      preview: '@ronin-agent /preview {app}\n\n…',
    });
    expect(of(listActions(PR_REF, gh(), changes(['apps/backoffice/a.ts', 'apps/webapp/b.ts']), 'Oskr814', APPS, PATHS))).not.toHaveProperty('app');
    expect(
      of(listActions(PR_REF, gh({ previews: [{ prNumber: 849, appName: 'webapp', url: '' }] }), changes(['apps/backoffice/a.ts']), 'Oskr814', APPS, PATHS)),
    ).toMatchObject({ app: 'webapp', appNote: 'arriba ahora' });
    expect(of(listActions(PR_REF, gh(), changes(['apps/backoffice/a.ts']), 'Oskr814', ['backoffice'], PATHS))).not.toHaveProperty('apps');
  });

  it('offers to stop a preview that is up, and auto-merge off when its label is on', () => {
    const actions = listActions(
      PR_REF,
      gh({ previews: [{ prNumber: 849, appName: 'backoffice', url: '' }] }),
      { fetchedAt: '', pr: discussion(849, { labels: ['ronin:auto-merge'] }) },
      'Oskr814',
    );
    expect(ids(actions)).toEqual(['resolve-conflicts', 'preview', 'preview-stop', 'auto-merge-off']);
    expect(actions[0].primary).toBe(false);
  });

  it("gives a blocked issue the way to unblock it, and its PR's commands aimed at the PR", () => {
    const actions = listActions({ kind: 'issue', number: 844, pr: 849 }, gh(), undefined, 'Oskr814');
    expect(ids(actions)).toEqual(['unblock', 'resolve-conflicts', 'preview', 'auto-merge-on', 'close-issue']);
    expect(actions[0]).toMatchObject({ target: 844, text: { required: false }, preview: '…' });
    expect(actions[1]).toMatchObject({ target: 849, label: 'Resolver conflictos en #849' });
    expect(actions[4]).toMatchObject({ target: 844, text: { required: false }, preview: '…' });
    expect(actions[4].help).toContain('#849 queda abierto');
  });

  it("offers an issue ronin doesn't manage to assign it, and a spike, a prototype or an exploration on one of the repo's apps", () => {
    const actions = listActions(NEW_REF, unmanaged(), undefined, 'Oskr814', APPS);
    expect(ids(actions)).toEqual(['assign', 'spike', 'spec', 'prototype', 'explore', 'close-issue']);
    expect(actions[0]).toMatchObject({ primary: true, target: 901, text: { required: false }, preview: '…' });
    expect(actions[1]).toMatchObject({ apps: APPS, preview: '@ronin-agent /spike {app} …' });
    expect(actions[2]).toMatchObject({ apps: APPS, text: { required: false }, preview: '@ronin-agent /spec {app} …' });
    expect(actions[3]).toMatchObject({ apps: APPS, text: { required: false }, preview: '@ronin-agent /prototype {app} …' });
    expect(actions[4]).toMatchObject({ apps: APPS, text: { required: false }, preview: '@ronin-agent /explore {app} …' });
  });

  it('offers only the assignment in a repo without apps, and only closing once ronin manages the issue', () => {
    expect(ids(listActions(NEW_REF, unmanaged(), undefined, 'Oskr814'))).toEqual(['assign', 'close-issue']);
    expect(ids(listActions(NEW_REF, unmanaged(['ronin']), undefined, 'Oskr814', APPS))).toEqual(['close-issue']);
    expect(
      ids(listActions({ kind: 'issue', number: 844 }, gh({ openIssues: [{ number: 844, title: '', url: '', labels: [] }] }), undefined, 'Oskr814', APPS)),
    ).toEqual(['unblock', 'close-issue']);
  });

  it('offers nothing for a PR that is no longer open', () => {
    expect(listActions(PR_REF, gh({ prs: [] }), undefined, 'Oskr814')).toEqual([]);
  });
});

describe('rerun-checks (#491)', () => {
  const failing = () => gh({ prs: [{ ...pr(849), checks: [{ name: 'CI', outcome: 'failed' }] }] });
  const detail = { fetchedAt: '', pr: discussion(849) };

  it('offers relaunching the failed checks only on a PR with a failed check', () => {
    expect(ids(listActions(PR_REF, failing(), detail, 'Oskr814'))).toContain('rerun-checks');
    expect(ids(listActions(PR_REF, gh(), detail, 'Oskr814'))).not.toContain('rerun-checks');
  });

  it('relaunches them as the person, without a comment, and says when none were from Actions', async () => {
    const post = vi.fn();
    const rerun = vi
      .fn()
      .mockResolvedValueOnce({ runs: 2, url: 'https://github.com/acme/product/pull/849/checks' })
      .mockResolvedValueOnce({ runs: 0, url: '' });
    const run = () =>
      runAction(ENTRY, PR_REF, failing(), detail, SESSION, 'rerun-checks', undefined, post, [], undefined, undefined, undefined, undefined, rerun);

    const done = await run();

    expect(done).toEqual({ url: 'https://github.com/acme/product/pull/849/checks', runs: 2 });
    expect(rerun).toHaveBeenCalledWith('gho_user', 'acme/product', 849);
    expect(post).not.toHaveBeenCalled();
    await expect(run()).rejects.toBeInstanceOf(ActionError);
  });
});

describe('internal-review (#491)', () => {
  it('offers asking for the internal review again only when it failed on the head', () => {
    const detail = { fetchedAt: '', pr: discussion(849) };

    expect(ids(listActions(PR_REF, gh(), { ...detail, internalReviewFailed: true }, 'Oskr814'))).toContain('internal-review');
    expect(ids(listActions(PR_REF, gh(), detail, 'Oskr814'))).not.toContain('internal-review');
  });
});

describe('actionComment', () => {
  it('is the command after the mention, with what to prepare below it, or just the answer', () => {
    expect(actionComment({ id: 'resolve-conflicts', command: '/resolve-conflicts' })).toBe('@ronin-agent /resolve-conflicts');
    expect(actionComment({ id: 'preview', command: '/preview' }, 'un cliente con 12 pedidos')).toBe('@ronin-agent /preview\n\nun cliente con 12 pedidos');
    expect(actionComment({ id: 'unblock', command: '' }, 'vamos con (b)\nsin fecha')).toBe('vamos con (b)\nsin fecha');
  });
});

describe('runAction', () => {
  const detail = { fetchedAt: '', pr: discussion(849, { mergeable: 'CONFLICTING' }) };

  it('writes the command as the person, with their token; the webhook does the rest', async () => {
    const done = await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'resolve-conflicts', undefined, post);
    expect(post).toHaveBeenCalledWith('gho_user', 'acme/product', 849, '@ronin-agent /resolve-conflicts');
    expect(done.url).toContain('issuecomment-77');
    expect(setIssueState).not.toHaveBeenCalled();
  });

  it('puts what to prepare under /preview, and auto-merge through its own command', async () => {
    await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'preview', '  un cliente con 12 pedidos ', post);
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 849, '@ronin-agent /preview\n\nun cliente con 12 pedidos');
    await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'preview', 'un cliente\ncon 12 pedidos', post, APPS, 'backoffice');
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 849, '@ronin-agent /preview backoffice\n\nun cliente\ncon 12 pedidos');
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'preview', '', post, APPS, 'otra')).rejects.toThrow('Falta la app');
    await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'auto-merge-on', undefined, post);
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 849, '@ronin-agent /auto-merge');
  });

  it('unblocks an issue: the answer as the person, the label by ronin', async () => {
    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', 'vamos con (b)', post);
    expect(post).toHaveBeenCalledWith('gho_user', 'acme/product', 844, 'vamos con (b)');
    expect(setIssueState).toHaveBeenCalledWith(844, 'in-progress');
  });

  it('with reflect, unblocks in the model, whose reflection takes the label off', async () => {
    model.reflect = true;

    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', '', post);

    expect(model.writes).toEqual(['unblock 844 oskr814', 'state 844 in-progress']);
    expect(setIssueState).not.toHaveBeenCalled();
  });

  it('with reflect, moves the label itself when the model could not write it', async () => {
    Object.assign(model, { reflect: true, written: false });

    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', '', post);

    expect(setIssueState).toHaveBeenCalledWith(844, 'in-progress');
  });

  it('unblocks an issue without an answer, with no comment (#491)', async () => {
    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', '   ', post);

    expect(post).not.toHaveBeenCalled();
    expect(setIssueState).toHaveBeenCalledWith(844, 'in-progress');
  });

  it("refuses what isn't available or is missing its text, before commenting", async () => {
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'unblock', 'x', post)).rejects.toBeInstanceOf(ActionError);
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'auto-merge-on', 'algo', post)).rejects.toThrow('no lleva texto');
    expect(post).not.toHaveBeenCalled();
  });

  it('assigns an issue to ronin as the person, after leaving the context as a plain comment', async () => {
    const done = await runAction(
      ENTRY,
      NEW_REF,
      unmanaged(),
      undefined,
      SESSION,
      'assign',
      ' el caso es un cliente sin pedidos ',
      post,
      APPS,
      undefined,
      assign,
    );
    expect(post).toHaveBeenCalledWith('gho_user', 'acme/product', 901, 'el caso es un cliente sin pedidos');
    expect(assign).toHaveBeenCalledWith('gho_user', 'acme/product', 901, ['ronin-agent']);
    expect(post.mock.invocationCallOrder[0]).toBeLessThan(assign.mock.invocationCallOrder[0]);
    expect(done.url).toBe('https://github.com/acme/product/issues/901');
  });

  it('assigns without commenting when there is no context', async () => {
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'assign', '', post, APPS, undefined, assign);
    expect(post).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledOnce();
  });

  it('writes a spike with its app and instruction on one line', async () => {
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spike', 'de dónde sale\nel total', post, APPS, 'backoffice', assign);
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 901, '@ronin-agent /spike backoffice de dónde sale el total');
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spike', undefined, post, APPS, 'webapp', assign);
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 901, '@ronin-agent /spike webapp');
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spec', 'en varias\nentregas', post, APPS, 'webapp', assign);
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 901, '@ronin-agent /spec webapp en varias entregas');
    expect(assign).not.toHaveBeenCalled();
  });

  it("refuses a spike on an app the repo doesn't have", async () => {
    await expect(runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spike', '', post, APPS, 'otra', assign)).rejects.toThrow('Falta la app');
    expect(post).not.toHaveBeenCalled();
  });

  it('closes an issue as the person, after leaving the reason as a plain comment', async () => {
    const done = await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'close-issue', '  Lo cubre otro issue ', post, [], undefined, assign, close);
    expect(post).toHaveBeenCalledWith('gho_user', 'acme/product', 901, 'Lo cubre otro issue');
    expect(close).toHaveBeenCalledWith('gho_user', 'acme/product', 901);
    expect(post.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(done).toEqual({ url: 'https://github.com/acme/product/issues/844' });
  });

  it('closes without commenting when there is no reason', async () => {
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'close-issue', '', post, [], undefined, assign, close);
    expect(post).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('does not close when GitHub refused the reason', async () => {
    post.mockRejectedValueOnce(new Error('403'));
    await expect(runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'close-issue', 'motivo', post, [], undefined, assign, close)).rejects.toThrow(
      '403',
    );
    expect(close).not.toHaveBeenCalled();
  });

  it('does not unblock when GitHub refused the comment', async () => {
    post.mockRejectedValueOnce(new Error('GitHub respondió 403'));
    await expect(runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', 'vamos', post)).rejects.toThrow('403');
    expect(setIssueState).not.toHaveBeenCalled();
  });
});

describe('runComment', () => {
  const detail = { fetchedAt: '', issue: discussion(844), pr: discussion(849) };

  it("comments on the tab's issue or PR as the person, with just what they wrote", async () => {
    await runComment(ENTRY, detail, SESSION, 'issue', '  el caso es con un cliente sin pedidos\n ', post);
    expect(post).toHaveBeenCalledWith('gho_user', 'acme/product', 844, 'el caso es con un cliente sin pedidos');
    const done = await runComment(ENTRY, detail, SESSION, 'pr', 'se ve bien en el teléfono', post);
    expect(post).toHaveBeenLastCalledWith('gho_user', 'acme/product', 849, 'se ve bien en el teléfono');
    expect(done.url).toContain('issuecomment-77');
  });

  it('refuses an empty comment, or a tab the item does not have', async () => {
    await expect(runComment(ENTRY, detail, SESSION, 'issue', '   ', post)).rejects.toThrow('Falta el texto.');
    await expect(runComment(ENTRY, { fetchedAt: '', issue: discussion(844) }, SESSION, 'pr', 'algo', post)).rejects.toBeInstanceOf(ActionError);
    expect(post).not.toHaveBeenCalled();
  });
});
