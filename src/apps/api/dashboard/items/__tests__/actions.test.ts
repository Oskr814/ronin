import type { ItemDetail } from '../types.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// With a database only to delegate: without one, what goes straight to ronin is a comment.
const db = vi.hoisted(() => ({ on: false }));
vi.mock('@domains/model/tracker-work.js', () => ({
  adoptRepoIssue: async (_db: unknown, _repo: string, issue: number) => model.writes.push(`adopt ${issue}`),
}));
// Whether its work had ended is read from the database (resume.pg.test.ts).
vi.mock('@domains/model/resume.js', () => ({
  delegateWork: async (_db: unknown, writes: { delegate: (...args: unknown[]) => Promise<void> }, _repo: string, target: unknown, by: string, opts: object) =>
    writes.delegate(target, by, ...(Object.keys(opts).length ? [opts] : [])),
}));
vi.mock('@platform/db/db.js', () => ({ getDb: () => (db.on ? {} : null) }));
vi.mock('@platform/config/config.js', () => ({
  config: { githubLogin: 'ronin-agent' },
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
// The model's writes (#501, B2c): the tracker shows their reflection.
const model = vi.hoisted(() => ({ fail: false, writes: [] as string[] }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    unblock: async (...args: unknown[]) => {
      if (model.fail) throw new Error('sin el trabajo');
      model.writes.push(['unblock', ...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : a))].join(' '));
    },
    delegate: async (...args: unknown[]) => {
      if (model.fail) throw new Error('sin el trabajo');
      model.writes.push(['delegate', ...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : a))].join(' '));
    },
    close: async (...args: unknown[]) => {
      if (model.fail) throw new Error('sin el trabajo');
      model.writes.push(['close', ...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : a))].join(' '));
    },
  }),
}));

// What the person writes on a PR goes by the code contract (#970): the fake.
const { fakeRepoCode, fakeRepoIssues, issueNumbered, openPr } = await import('./fake-code.js');
const code = vi.hoisted(() => ({ repo: null as unknown as import('@platform/integrations/registry/code-of.js').RepoCode }));
const PERSON = vi.hoisted(() => ({ id: 'u-oskr', login: 'oskr814' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => code.repo, personIdentity: async () => PERSON }));
// The spec an issue has going on when it closes: actions-spec.test.ts.
vi.mock('@apps/api/dashboard/spec/stop.js', () => ({ stopSpecOf: async () => {} }));
// And on an issue, by the issues contract.
const tracker = vi.hoisted(() => ({ repo: null as unknown as import('@platform/integrations/registry/issues-of.js').RepoIssues }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => tracker.repo }));

const { actionComment, runComment, ActionError, askReasonForRequest, runAction: runListed } = await import('../actions.js');
const { listActions, runAction } = await import('./listed.js');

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
  issues: [{ number: 844, title: '', url: '', status: 'blocked' as const, id: 'acme/product#844', key: 'acme/product#844', slices: [] }],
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
  comments: [],
  ...extra,
});
const NEW_REF = { kind: 'issue' as const, number: 901 };
const unmanaged = () => gh({ openIssues: [{ number: 901, title: '', url: '' }] });
const close = vi.fn();
const APPS = ['webapp', 'backoffice'];
const PR_REF = { kind: 'pr' as const, number: 849, issue: 844 };
const ids = (actions: Array<{ id: string }>) => actions.map((a) => a.id);
const TRACKER = { connectionId: 'c-linear', kind: 'work' as const, id: 'ENG-12' };
const WORK_REF = { kind: 'work' as const, id: 'tienda/ENG-12', key: 'ENG-12', tracker: TRACKER };
const WORK_DOC = { tracker: 'Linear', key: 'ENG-12', title: '', body: '', url: '', status: 'open' as const, stateName: 'Todo', comments: [] };

beforeEach(() => {
  Object.assign(model, { fail: false, writes: [] });
  db.on = false;
  close.mockReset().mockResolvedValue({ url: 'https://github.com/acme/product/issues/844' });
  post.mockReset().mockResolvedValue({ id: 77, url: 'https://github.com/acme/product/pull/849#issuecomment-77' });
});

describe('listActions', () => {
  it("offers a PR's commands, resolving conflicts first when it has them", () => {
    const actions = listActions(PR_REF, gh(), { fetchedAt: '', pr: discussion(849, { mergeable: 'CONFLICTING' }) }, 'Oskr814');
    expect(ids(actions)).toEqual(['resolve-conflicts', 'preview', 'auto-merge-on', 'approve', 'request-changes', 'close-pr', 'to-draft', 'edit-pr', 'comment']);
    expect(actions[0]).toMatchObject({ primary: true, target: 849 });
  });

  it('offers the apps for a preview when there are several, picking the one up or the only one the PR changes', () => {
    const PATHS = { webapp: 'apps/webapp', backoffice: 'apps/backoffice' };
    const changes = (files: string[]) => ({ fetchedAt: '', pr: discussion(849, { files }) });
    const of = (actions: Array<{ id: string }>) => actions.find((a) => a.id === 'preview');
    expect(of(listActions(PR_REF, gh(), changes(['apps/backoffice/src/a.tsx', 'packages/ui/b.tsx']), 'Oskr814', APPS, PATHS))).toMatchObject({
      apps: APPS,
      app: 'backoffice',
      appNote: 'la que cambia el pull request',
      preview: '@ronin-agent /preview {app}\n\n…',
    });
    expect(of(listActions(PR_REF, gh(), changes(['apps/backoffice/a.ts', 'apps/webapp/b.ts']), 'Oskr814', APPS, PATHS))).not.toHaveProperty('app');
    expect(
      of(listActions(PR_REF, gh({ previews: [{ prNumber: 849, appName: 'webapp', url: '' }] }), changes(['apps/backoffice/a.ts']), 'Oskr814', APPS, PATHS)),
    ).toMatchObject({ app: 'webapp', appNote: 'arriba ahora' });
    expect(of(listActions(PR_REF, gh(), changes(['apps/backoffice/a.ts']), 'Oskr814', ['backoffice'], PATHS))).not.toHaveProperty('apps');
  });

  it('offers to resume a paused preview with its data, never to edit it live', () => {
    const paused = { prNumber: 849, appName: 'backoffice', url: '', sha: 'a', paused: { at: '2026-12-07T10:00:00Z', by: 'ttl' as const } };

    const actions = listActions(PR_REF, gh({ previews: [paused] }), { fetchedAt: '', pr: discussion(849) }, 'Oskr814');

    expect(actions.find((a) => a.id === 'preview')).toMatchObject({ label: 'Reanudar la preview', help: expect.stringContaining('con sus datos') });
    expect(ids(actions)).not.toContain('live-edit');
    expect(ids(actions)).not.toContain('preview-data');
    expect(actions.find((a) => a.id === 'preview-stop')?.help).toContain('pausada');
  });

  it('offers to stop a preview that is up, and auto-merge off when the model has it on (#970)', () => {
    const actions = listActions(
      PR_REF,
      gh({ previews: [{ prNumber: 849, appName: 'backoffice', url: '' }] }),
      { fetchedAt: '', pr: discussion(849, { autoMerge: true }) },
      'Oskr814',
    );
    expect(ids(actions)).toEqual([
      'resolve-conflicts',
      'preview-data',
      'preview',
      'preview-stop',
      'auto-merge-off',
      'approve',
      'request-changes',
      'close-pr',
      'to-draft',
      'edit-pr',
      'comment',
    ]);
    expect(actions[0].primary).toBe(false);
  });

  it('offers Comentar, in the box under the conversation, only with an issue or a PR read (#959)', () => {
    // Act
    const withIssue = listActions({ kind: 'issue', number: 844 }, gh(), { fetchedAt: '', issue: discussion(844) }, 'Oskr814');
    const unread = listActions({ kind: 'issue', number: 844 }, gh(), undefined, 'Oskr814');

    // Assert
    expect(withIssue.find((a) => a.id === 'comment')).toMatchObject({ label: 'Comentar', place: 'composer', confirm: true });
    expect(ids(unread)).not.toContain('comment');
  });

  it("offers changing an issue's text to the chat only, and not on one that's only read here (#1198)", () => {
    // Act
    const own = listActions({ kind: 'issue', number: 844 }, gh(), { fetchedAt: '', issue: discussion(844) }, 'Oskr814');
    const readOnly = listActions({ kind: 'issue', number: 844 }, gh(), { fetchedAt: '', issue: { ...discussion(844), readOnly: true } }, 'Oskr814');

    // Assert
    expect(own.find((a) => a.id === 'edit-issue')).toMatchObject({ place: 'chat', target: 844 });
    expect(ids(readOnly)).not.toContain('edit-issue');
  });

  it("gives a blocked issue the way to unblock it, and its PR's commands aimed at the PR", () => {
    const actions = listActions({ kind: 'issue', number: 844, pr: 849 }, gh(), undefined, 'Oskr814');
    expect(ids(actions)).toEqual(['unblock', 'resolve-conflicts', 'preview', 'auto-merge-on', 'pause-work', 'finish-work', 'discard-work']);
    expect(actions[0]).toMatchObject({ target: 844, text: { required: false }, preview: '…' });
    expect(actions[1]).toMatchObject({ target: 849, label: 'Resolver conflictos en #849' });
    expect(actions[5]).toMatchObject({ label: 'Marcar como hecho', target: 844, text: { required: false }, preview: '…' });
    expect(actions[6]).toMatchObject({ label: 'Descartar', target: 844, text: { required: false }, preview: '…' });
    expect(actions[6].help).toContain('#849 queda abierto');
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

  it('offers a spike and a spec, without an app to choose, while the repo has no manifest', () => {
    // Arrange
    const undelegated = gh({
      issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'other' as const, slices: [], undelegated: true as const }],
    });

    // Act
    const issue = listActions(NEW_REF, unmanaged(), undefined, 'Oskr814', []);
    const work = listActions(WORK_REF, undelegated, { fetchedAt: '', work: WORK_DOC }, 'Oskr814', []);
    const blocked = listActions({ kind: 'issue', number: 844 }, gh(), undefined, 'Oskr814', []);

    // Assert
    expect(ids(issue)).toEqual(['assign', 'spike', 'spec', 'close-issue']);
    expect(issue[1].apps).toBeUndefined();
    expect(issue[2]).toMatchObject({ opens: 'spec', command: 'pedir un spec' });
    expect(ids(work)).toContain('spec');
    expect(ids(work)).not.toContain('explore');
    for (const list of [issue, work, blocked]) expect(list.find((a) => a.id === 'spec')?.apps).toBeUndefined();
  });

  it('opens the conversation of a spec from «Pedir un spec», where to start as its text', () => {
    // Act
    const spec = listActions(NEW_REF, unmanaged(), undefined, 'Oskr814', APPS).find((a) => a.id === 'spec');

    // Assert
    expect(spec).toMatchObject({ opens: 'spec', apps: APPS, text: { required: false, label: 'Por dónde empezar (opcional)' } });
    expect(spec).not.toHaveProperty('direct');
  });

  it('offers closing an issue with a spec under way, not asking for another, delegating or stopping it', () => {
    // Arrange
    const talking = gh({
      openIssues: [{ number: 901, title: '', url: '' }],
      specs: [{ id: 'sp1', issue: '901', requestedBy: 'ana-dev', working: false, prNumber: null, prState: null, drafted: true, local: true }],
    });
    const linear = gh({
      issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'other' as const, slices: [], undelegated: true as const }],
      specs: [{ id: 'sp2', issue: 'eng-12', requestedBy: 'ana-dev', working: true, prNumber: null, prState: null, drafted: false, local: false }],
    });

    // Act
    const issue = listActions(NEW_REF, talking, undefined, 'Oskr814', APPS);
    const work = listActions(WORK_REF, linear, { fetchedAt: '', work: WORK_DOC }, 'Oskr814', APPS);

    // Assert
    expect(ids(issue)).toEqual(['spike', 'prototype', 'explore', 'approve-spec', 'close-issue']);
    expect(ids(work)).toEqual(['explore', 'discard-work']);
  });

  it('offers approving a spec of the specs git with a draft, while ronin is not answering (#1141)', () => {
    // Arrange
    const spec = { id: 'sp1', issue: '901', requestedBy: 'ana-dev', prNumber: null, prState: null, local: true };
    const at = (over: object) => gh({ openIssues: [{ number: 901, title: '', url: '' }], specs: [{ ...spec, working: false, drafted: true, ...over }] });

    // Act
    const ready = listActions(NEW_REF, at({}), undefined, 'Oskr814', APPS);
    const answering = ids(listActions(NEW_REF, at({ working: true }), undefined, 'Oskr814', APPS));
    const empty = ids(listActions(NEW_REF, at({ drafted: false }), undefined, 'Oskr814', APPS));

    // Assert
    expect(ready.find((a) => a.id === 'approve-spec')).toMatchObject({ opens: 'spec-approve', label: 'Aprobar el spec', place: 'head' });
    expect(answering).not.toContain('approve-spec');
    expect(empty).not.toContain('approve-spec');
  });

  it('does not offer opening the pull request of a spec that has it open, asked for, or in the specs git, which is approved instead', () => {
    // Arrange
    const withPr = gh({
      openIssues: [{ number: 901, title: '', url: '' }],
      specs: [{ id: 'sp1', issue: '901', requestedBy: 'ana-dev', working: false, prNumber: 212, prState: 'open', drafted: true, local: false }],
    });
    const asked = gh({
      openIssues: [{ number: 901, title: '', url: '' }],
      specs: [{ id: 'sp1', issue: '901', requestedBy: 'ana-dev', working: true, prNumber: null, prState: 'requested', drafted: true, local: false }],
    });
    // In the workspace's specs git (#1141): it never has one.
    const local = gh({
      openIssues: [{ number: 901, title: '', url: '' }],
      specs: [{ id: 'sp1', issue: '901', requestedBy: 'ana-dev', working: false, prNumber: null, prState: null, drafted: true, local: true }],
    });

    // Act
    const open = ids(listActions(NEW_REF, withPr, undefined, 'Oskr814', APPS));
    const opening = ids(listActions(NEW_REF, asked, undefined, 'Oskr814', APPS));
    const inSpecsGit = ids(listActions(NEW_REF, local, undefined, 'Oskr814', APPS));

    // Assert
    expect(open).toEqual(['spike', 'prototype', 'explore', 'close-issue']);
    expect(opening).toEqual(['spike', 'prototype', 'explore', 'close-issue']);
    expect(inSpecsGit).toEqual(['spike', 'prototype', 'explore', 'approve-spec', 'close-issue']);
  });

  it("offers delegating, a spike and a spec in a repo without apps, and the work's actions once the model has it (no label decides it, #970)", () => {
    expect(ids(listActions(NEW_REF, unmanaged(), undefined, 'Oskr814'))).toEqual(['assign', 'spike', 'spec', 'close-issue']);
    expect(ids(listActions({ kind: 'issue', number: 844 }, gh({ openIssues: [{ number: 844, title: '', url: '' }] }), undefined, 'Oskr814', APPS))).toEqual([
      'unblock',
      'spec',
      'pause-work',
      'finish-work',
      'discard-work',
    ]);
  });

  it("offers only discarding a work of ronin's that didn't start yet", () => {
    const waiting = gh({ issues: [{ ...gh().issues[0], status: 'other' as const }] });

    expect(ids(listActions({ kind: 'issue', number: 844 }, waiting, undefined, 'Oskr814'))).toEqual(['discard-work']);
  });

  it('offers an imported issue that nobody delegated what one ronin does not have: delegating it, a spike, a spec, a prototype or an exploration', () => {
    // Arrange
    const imported = { ...gh().issues[0], status: 'other' as const, undelegated: true as const };
    const ref = { kind: 'issue' as const, number: 844 };

    // Act
    const actions = listActions(ref, gh({ issues: [imported] }), undefined, 'Oskr814', APPS);
    const delegated = listActions(ref, gh({ issues: [{ ...imported, undelegated: undefined }] }), undefined, 'Oskr814', APPS);

    // Assert
    expect(ids(actions)).toEqual(['assign', 'spike', 'spec', 'prototype', 'explore', 'discard-work']);
    expect(actions[0]).toMatchObject({ primary: true, label: 'Delegar', target: 844 });
    expect(ids(delegated)).toEqual(['discard-work']);
  });

  it('offers taking up again an issue whose work ended and is open again, and not a spec of it', () => {
    // Arrange
    const reopened = gh({ issues: [], openIssues: [{ number: 844, title: 'El total', url: '' }] });
    const ref = { kind: 'issue' as const, number: 844 };
    const listed = (ended: ItemDetail['ended']) => listActions(ref, reopened, { fetchedAt: '', ended }, 'Oskr814', APPS);

    // Act
    const discarded = listed({ as: 'discarded' });
    const onChange = listed({ as: 'done', onChange: 51 });
    const nothingLeft = listed({ as: 'done', stop: 'Ya se hicieron todas sus partes' });

    // Assert
    expect(ids(discarded)).toEqual(['assign', 'spike', 'prototype', 'explore', 'close-issue']);
    expect(discarded[0]).toMatchObject({ label: 'Retomar', primary: true, target: 844, resumes: { onChange: false } });
    expect(onChange[0]).toMatchObject({ label: 'Retomar', resumes: { onChange: true } });
    expect(onChange[0].help).toContain('sigue con el pull request que quedó abierto');
    expect(ids(nothingLeft)).not.toContain('assign');
  });

  it('offers it on another tracker too, only while its issue is open there', () => {
    // Arrange
    const listed = (status: 'open' | 'closed') =>
      listActions(WORK_REF, gh({ issues: [] }), { fetchedAt: '', work: { ...WORK_DOC, status }, ended: { as: 'discarded' } }, 'Oskr814', APPS);

    // Act
    const open = listed('open');
    const closed = listed('closed');

    // Assert
    expect(ids(open)).toEqual(['assign']);
    expect(open[0]).toMatchObject({ label: 'Retomar' });
    expect(open[0]).not.toHaveProperty('target');
    expect(ids(closed)).toEqual([]);
  });

  it('offers a work of another tracker that nobody delegated what an issue nobody took has: delegating it, a spec or an exploration', () => {
    const linear = gh({
      issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'other' as const, slices: [], undelegated: true as const }],
    });

    const actions = listActions(WORK_REF, linear, { fetchedAt: '', work: WORK_DOC }, 'Oskr814', APPS);
    const delegated = listActions(
      WORK_REF,
      gh({ issues: [{ ...linear.issues[0], undelegated: undefined }] }),
      { fetchedAt: '', work: WORK_DOC },
      'Oskr814',
      APPS,
    );

    expect(ids(actions)).toEqual(['assign', 'spec', 'explore', 'discard-work']);
    expect(actions[0]).toMatchObject({ primary: true, label: 'Delegar' });
    expect(actions[0]).not.toHaveProperty('target');
    expect(ids(delegated)).toEqual(['discard-work']);
  });

  it('offers a work of another tracker its unblocking and its closing, without a text, straight to the model', () => {
    const linear = gh({ issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'blocked' as const, slices: [] }] });

    const actions = listActions(WORK_REF, linear, { fetchedAt: '', work: WORK_DOC }, 'Oskr814');

    expect(ids(actions)).toEqual(['unblock', 'spec', 'pause-work', 'finish-work', 'discard-work']);
    for (const action of actions) expect(action).not.toHaveProperty('target');
    for (const action of actions.filter((a) => a.id !== 'pause-work' && a.id !== 'spec')) expect(action).not.toHaveProperty('text');
    expect(actions[0].direct).toBeUndefined();
    expect(actions[4].help).toContain('Linear lo muestra cerrado como no planeado');
  });

  it('offers a delegated issue blocked before any pull request to become a spec instead, and no unblocking while it goes on', () => {
    // Arrange
    const linear = gh({ issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'blocked' as const, slices: [] }] });
    const talking = gh({
      issues: linear.issues,
      specs: [{ id: 'sp2', issue: 'eng-12', requestedBy: 'ana-dev', working: true, prNumber: null, prState: null, drafted: false, local: false }],
    });
    const fixing = gh({ issues: [{ ...linear.issues[0], prs: [849] }] });

    // Act
    const work = listActions(WORK_REF, linear, { fetchedAt: '', work: WORK_DOC }, 'Oskr814', APPS);
    const issue = listActions({ kind: 'issue', number: 844 }, gh(), undefined, 'Oskr814', APPS);
    const during = listActions(WORK_REF, talking, { fetchedAt: '', work: WORK_DOC }, 'Oskr814', APPS);
    const withPr = listActions({ kind: 'issue', number: 844, pr: 849 }, gh(), undefined, 'Oskr814', APPS);

    // Assert
    expect(ids(work)).toEqual(['unblock', 'spec', 'pause-work', 'finish-work', 'discard-work']);
    expect(work[1]).toMatchObject({ label: 'Convertir en spec', opens: 'spec', apps: APPS, text: { required: false } });
    expect(work[1].help).toContain('sigue bloqueado');
    expect(ids(issue).slice(0, 2)).toEqual(['unblock', 'spec']);
    expect(ids(during)).toEqual(['pause-work', 'finish-work', 'discard-work']);
    expect(ids(withPr)).not.toContain('spec');
    expect(ids(listActions(WORK_REF, fixing, { fetchedAt: '', work: WORK_DOC }, 'Oskr814', APPS))).not.toContain('spec');
  });

  it('offers a work of another tracker to retry or discard its writes that did not go out, on its PR when it has one', () => {
    const linear = gh({ issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'in_review' as const, slices: [] }] });
    const stuck = { stuckWrites: [{ key: 'ENG-12', expired: false, writes: [{ operation: 'issues.linkChange', what: 'el enlace', error: 'invalid' }] }] };

    const withPr = listActions({ ...WORK_REF, pr: 1324 }, linear, { fetchedAt: '', work: WORK_DOC, ...stuck }, 'Oskr814');
    const without = listActions(WORK_REF, linear, { fetchedAt: '', work: WORK_DOC, ...stuck }, 'Oskr814');

    expect(withPr.filter((a) => a.id.endsWith('-writes')).map((a) => [a.id, a.label, a.target])).toEqual([
      ['retry-writes', 'Reintentar la escritura', 1324],
      ['discard-writes', 'Descartar la escritura', 1324],
    ]);
    expect(without.find((a) => a.id === 'discard-writes')).not.toHaveProperty('target');
  });

  it('offers nothing for a PR that is no longer open', () => {
    expect(listActions(PR_REF, gh({ prs: [] }), undefined, 'Oskr814')).toEqual([]);
  });
});

// #699: an issue of another tracker that ronin doesn't have yet, as a GitHub issue nobody took.
describe('listActions on an issue of another tracker not yet delegated', () => {
  const pending = (repos: string[]) => ({ ...WORK_REF, pending: { workspace: 'tienda', repos } });

  it('offers delegating it, and a spec and an exploration where the repo has apps, none with a comment', () => {
    const actions = listActions(pending(['acme/product']), gh(), { fetchedAt: '', work: WORK_DOC }, 'oskr814', APPS);

    expect(ids(actions)).toEqual(['assign', 'spec', 'explore']);
    expect(actions.every((a) => a.target === undefined && !a.direct)).toBe(true);
    expect(actions[0].repos).toBeUndefined();
    expect(actions[0].help).toContain('comentarios de Linear');
  });

  it('lets the repo be chosen when the workspace has several, and only delegating or a spec without apps', () => {
    const actions = listActions(pending(['acme/product', 'acme/web']), gh(), undefined, 'oskr814', []);

    expect(ids(actions)).toEqual(['assign', 'spec']);
    expect(actions[0].repos).toEqual(['acme/product', 'acme/web']);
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
    // Arrange
    const post = vi.fn();
    const { fake, code: repo } = fakeRepoCode('acme/product');
    code.repo = repo;
    const ref = await openPr(fake, 'acme/product', 849, 'ronin/844/slice-1');
    fake.world.setCheck(ref, 'CI', 'failure', undefined, undefined, 'falló');
    fake.world.setCheck(ref, 'test', 'failure', undefined, undefined, 'falló');
    const rerun = vi.spyOn(fake.ci!, 'rerunFailedChecks');
    const listed = () => gh({ prs: [{ ...pr(849), url: 'https://github.com/acme/product/pull/849', checks: [{ name: 'CI', outcome: 'failed' }] }] });
    const run = () => runAction(ENTRY, PR_REF, listed(), detail, SESSION, 'rerun-checks', undefined, post);

    // Act
    const done = await run();

    // Assert
    expect(done).toEqual({ url: `${(await fake.getChange(ref)).url}/checks`, runs: 2 });
    expect(rerun).toHaveBeenCalledWith(expect.objectContaining({ id: ref.id }), PERSON);
    expect(post).not.toHaveBeenCalled();
    await expect(run()).rejects.toBeInstanceOf(ActionError);
  });

  it("says so where the host doesn't run the checks itself", async () => {
    // Arrange
    code.repo = fakeRepoCode('acme/product', { capabilities: { ciJobs: false } }).code;

    // Act
    const run = runAction(ENTRY, PR_REF, failing(), detail, SESSION, 'rerun-checks', undefined, post);

    // Assert
    await expect(run).rejects.toThrow('no vuelve a correr sus checks');
  });
});

describe('internal-review (#491)', () => {
  it('offers asking for the internal review again only when it failed on the head', () => {
    const detail = { fetchedAt: '', pr: discussion(849) };

    expect(ids(listActions(PR_REF, gh(), { ...detail, internalReviewFailed: true }, 'Oskr814'))).toContain('internal-review');
    expect(ids(listActions(PR_REF, gh(), detail, 'Oskr814'))).not.toContain('internal-review');
  });
});

describe('askReasonForRequest (#739)', () => {
  it('makes the reason required to close not planned what someone asked for in the portal', () => {
    const actions = [
      { id: 'close-issue', label: 'Cerrar el issue', command: 'close', preview: '', text: { required: false, label: 'Por qué (opcional)', placeholder: '' } },
      { id: 'finish-work', label: 'Marcar como hecho', command: 'hecho', preview: '', text: { required: false, label: 'Por qué (opcional)', placeholder: '' } },
    ] as Parameters<typeof askReasonForRequest>[0];

    const asked = askReasonForRequest(actions);

    expect(asked[0].text).toMatchObject({ required: true, label: 'Por qué: le llega a quien lo pidió en el portal' });
    expect(asked[1].text?.required).toBe(false);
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
    expect(post).toHaveBeenCalledWith('oskr814', 'acme/product', 849, '@ronin-agent /resolve-conflicts', 'pr');
    expect(done.url).toContain('issuecomment-77');
    expect(model.writes).toEqual([]);
  });

  it('puts what to prepare under /preview, and auto-merge through its own command', async () => {
    await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'preview', '  un cliente con 12 pedidos ', post);
    expect(post).toHaveBeenLastCalledWith('oskr814', 'acme/product', 849, '@ronin-agent /preview\n\nun cliente con 12 pedidos', 'pr');
    await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'preview', 'un cliente\ncon 12 pedidos', post, APPS, 'backoffice');
    expect(post).toHaveBeenLastCalledWith('oskr814', 'acme/product', 849, '@ronin-agent /preview backoffice\n\nun cliente\ncon 12 pedidos', 'pr');
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'preview', '', post, APPS, 'otra')).rejects.toThrow('Falta la aplicación');
    await runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'auto-merge-on', undefined, post);
    expect(post).toHaveBeenLastCalledWith('oskr814', 'acme/product', 849, '@ronin-agent /auto-merge', 'pr');
  });

  it('unblocks an issue: the answer as the person, the block in the model, whose reflection takes the label off', async () => {
    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', 'vamos con (b)', post);

    expect(post).toHaveBeenCalledWith('oskr814', 'acme/product', 844, 'vamos con (b)', 'issue');
    expect(model.writes).toEqual(['unblock 844 oskr814']);
  });

  it('says so when the model could not unblock it', async () => {
    model.fail = true;

    await expect(runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', '', post)).rejects.toThrow('No se pudo destrabar #844');
  });

  it('unblocks an issue without an answer, with no comment (#491)', async () => {
    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', '   ', post);

    expect(post).not.toHaveBeenCalled();
    expect(model.writes).toEqual(['unblock 844 oskr814']);
  });

  it("refuses what isn't available or is missing its text, before commenting", async () => {
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'unblock', 'x', post)).rejects.toBeInstanceOf(ActionError);
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'auto-merge-on', 'algo', post)).rejects.toThrow('no lleva texto');
    // Offered, but decided in its own route: never a comment to ronin.
    await expect(runAction(ENTRY, PR_REF, gh(), detail, SESSION, 'approve', undefined, post)).rejects.toThrow('no está disponible');
    expect(post).not.toHaveBeenCalled();
  });

  it('delegates an issue to ronin in the model (B5c), after leaving the context as a plain comment as the person', async () => {
    db.on = true;
    post.mockImplementation(async () => model.writes.push('comment') && { id: 1, url: '' });

    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'assign', ' el caso es un cliente sin pedidos ', post, APPS);

    expect(post).toHaveBeenCalledWith('oskr814', 'acme/product', 901, 'el caso es un cliente sin pedidos', 'issue');
    expect(model.writes).toEqual(['comment', 'adopt 901', 'delegate 901 oskr814']);
  });

  it('delegates without commenting when there is no context', async () => {
    db.on = true;

    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'assign', '', post, APPS);

    expect(post).not.toHaveBeenCalled();
    expect(model.writes).toContain('delegate 901 oskr814');
  });

  // #1040: from a branch the repository has, other than the main one.
  it('delegates it on the branch picked as its base, and refuses one the repository does not have', async () => {
    db.on = true;
    const entry = { ...ENTRY, worktreeBaseRef: 'origin/main' };
    code.repo = fakeRepoCode('acme/product').code;
    code.repo.code.listBranches = async (_project, filter) =>
      [{ name: 'main' }, { name: 'ronin/app-123-total' }]
        .filter((b) => b.name.includes(filter?.query ?? ''))
        .map((b) => ({ ...b, committedAt: null, change: null }));

    await runAction(
      entry,
      NEW_REF,
      unmanaged(),
      undefined,
      SESSION,
      'assign',
      '',
      post,
      APPS,
      undefined,
      undefined,
      undefined,
      undefined,
      'ronin/app-123-total',
    );
    await runAction(entry, NEW_REF, unmanaged(), undefined, SESSION, 'assign', '', post, APPS, undefined, undefined, undefined, undefined, 'main');
    const missing = runAction(
      entry,
      NEW_REF,
      unmanaged(),
      undefined,
      SESSION,
      'assign',
      '',
      post,
      APPS,
      undefined,
      undefined,
      undefined,
      undefined,
      'no-existe',
    );

    await expect(missing).rejects.toThrow('No hay ninguna rama no-existe en acme/product.');
    expect(model.writes.filter((w) => w.startsWith('delegate'))).toEqual(['delegate 901 oskr814 {"base":"ronin/app-123-total"}', 'delegate 901 oskr814']);
  });

  it("closes a work of ronin's in the model, done or discarded, after leaving the reason as the person", async () => {
    post.mockImplementation(async () => model.writes.push('comment') && { id: 1, url: 'https://github.com/acme/product/issues/844#issuecomment-1' });

    const done = await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'discard-work', ' lo cubre otro ', post);
    await runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'finish-work', '', post);

    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith('oskr814', 'acme/product', 844, 'lo cubre otro', 'issue');
    expect(model.writes).toEqual(['comment', 'close 844 discarded oskr814', 'close 844 done oskr814']);
    expect(done.url).toBe('https://github.com/acme/product/issues/844#issuecomment-1');
    expect(close).not.toHaveBeenCalled();
  });

  it('unblocks and closes a work of another tracker in the model, by its issue there', async () => {
    const linear = gh({ issues: [{ id: 'tienda/ENG-12', key: 'ENG-12', title: '', url: '', status: 'blocked' as const, slices: [] }] });
    const detail = { fetchedAt: '', work: WORK_DOC };

    await runAction(ENTRY, WORK_REF, linear, detail, SESSION, 'unblock', undefined, post);
    await runAction(ENTRY, WORK_REF, linear, detail, SESSION, 'discard-work', undefined, post);

    expect(model.writes).toEqual([`unblock ${JSON.stringify(TRACKER)} oskr814`, `close ${JSON.stringify(TRACKER)} discarded oskr814`]);
    expect(post).not.toHaveBeenCalled();
    await expect(runAction(ENTRY, WORK_REF, linear, detail, SESSION, 'unblock', 'una respuesta', post)).rejects.toThrow('no lleva texto');
  });

  it('says so when the model could not close it', async () => {
    model.fail = true;

    await expect(runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'discard-work', '', post)).rejects.toThrow(
      'No se pudo cerrar #844',
    );
  });

  it('writes a spike with its app and instruction on one line', async () => {
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spike', 'de dónde sale\nel total', post, APPS, 'backoffice');
    expect(post).toHaveBeenLastCalledWith('oskr814', 'acme/product', 901, '@ronin-agent /spike backoffice de dónde sale el total', 'issue');
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spike', undefined, post, APPS, 'webapp');
    expect(post).toHaveBeenLastCalledWith('oskr814', 'acme/product', 901, '@ronin-agent /spike webapp', 'issue');
  });

  it("leaves a spec to its own conversation (#772): it's not asked with a comment", async () => {
    // Act
    const asked = runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spec', 'en varias\nentregas', post, APPS, 'webapp');

    // Assert
    await expect(asked).rejects.toThrow('Esa acción no está disponible');
    expect(post).not.toHaveBeenCalled();
  });

  it("refuses a spike on an app the repo doesn't have", async () => {
    await expect(runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'spike', '', post, APPS, 'otra')).rejects.toThrow('Falta la aplicación');
    expect(post).not.toHaveBeenCalled();
  });

  it('closes an issue as the person, after leaving the reason as a plain comment', async () => {
    const done = await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'close-issue', '  Lo cubre otro issue ', post, [], undefined, close);
    expect(post).toHaveBeenCalledWith('oskr814', 'acme/product', 901, 'Lo cubre otro issue', 'issue');
    expect(close).toHaveBeenCalledWith('oskr814', 'acme/product', 901);
    expect(post.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(done).toEqual({ url: 'https://github.com/acme/product/issues/844' });
  });

  it('closes without commenting when there is no reason', async () => {
    await runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'close-issue', '', post, [], undefined, close);
    expect(post).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('does not close when GitHub refused the reason', async () => {
    post.mockRejectedValueOnce(new Error('403'));
    await expect(runAction(ENTRY, NEW_REF, unmanaged(), undefined, SESSION, 'close-issue', 'motivo', post, [], undefined, close)).rejects.toThrow('403');
    expect(close).not.toHaveBeenCalled();
  });

  it('does not unblock when GitHub refused the comment', async () => {
    post.mockRejectedValueOnce(new Error('GitHub respondió 403'));
    await expect(runAction(ENTRY, { kind: 'issue', number: 844 }, gh(), undefined, SESSION, 'unblock', 'vamos', post)).rejects.toThrow('403');
    expect(model.writes).toEqual([]);
  });
});

describe('runComment', () => {
  const detail = { fetchedAt: '', issue: discussion(844), pr: discussion(849) };

  it("comments on the tab's issue or PR as the person, with just what they wrote", async () => {
    // Arrange
    const { fake, code: repo } = fakeRepoCode('acme/product');
    code.repo = repo;
    const ref = await openPr(fake, 'acme/product', 849, 'ronin/844/slice-1');
    const { fake: issues, issues: repoIssues } = fakeRepoIssues('acme/product');
    tracker.repo = repoIssues;
    const issue = issueNumbered(issues, 844, { title: 'Pedidos' });

    // Act
    const onIssue = await runComment(ENTRY, detail, SESSION, 'issue', '  el caso es con un cliente sin pedidos\n ');
    const done = await runComment(ENTRY, detail, SESSION, 'pr', 'se ve bien en el teléfono');

    // Assert
    expect(issues.world.comments(issue)).toEqual([expect.objectContaining({ body: 'el caso es con un cliente sin pedidos', author: PERSON })]);
    expect(onIssue).toMatchObject({ number: 844, comment: { author: 'oskr814', body: 'el caso es con un cliente sin pedidos' } });
    const { comments } = await fake.discussion(ref);
    expect(comments.map((c) => [c.author?.login, c.body])).toEqual([['oskr814', 'se ve bien en el teléfono']]);
    expect(done).toMatchObject({ url: comments[0]!.url, number: 849, comment: { author: 'oskr814', body: 'se ve bien en el teléfono' } });
  });

  it('refuses an empty comment, or a tab the item does not have', async () => {
    await expect(runComment(ENTRY, detail, SESSION, 'issue', '   ', post)).rejects.toThrow('Falta el texto.');
    await expect(runComment(ENTRY, { fetchedAt: '', issue: discussion(844) }, SESSION, 'pr', 'algo', post)).rejects.toBeInstanceOf(ActionError);
    expect(post).not.toHaveBeenCalled();
  });
});

// A GitHub issue of a workspace on Linear or JIRA (#1294): shown, never written on.
describe('a GitHub issue outside the tracker', () => {
  const old = { fetchedAt: '', issue: discussion(844, { readOnly: true }) };
  const ISSUE = { kind: 'issue' as const, number: 844 };

  it('offers no commenting, and ends its work without a comment', () => {
    // Act
    const inTracker = listActions(ISSUE, gh(), { fetchedAt: '', issue: discussion(844) }, 'oskr814');
    const outside = listActions(ISSUE, gh(), old, 'oskr814');
    const withPr = listActions({ ...ISSUE, pr: 849 }, gh(), { ...old, pr: discussion(849) }, 'oskr814');

    // Assert
    expect(inTracker.map((a) => a.id)).toContain('comment');
    expect(inTracker.find((a) => a.id === 'discard-work')?.text).toBeDefined();
    expect(outside.map((a) => a.id)).not.toContain('comment');
    expect(outside.find((a) => a.id === 'discard-work')).toMatchObject({ noComment: true });
    expect(outside.find((a) => a.id === 'discard-work')).not.toHaveProperty('text');
    expect(withPr.map((a) => a.id)).toContain('comment');
  });

  it('offers neither delegating nor closing it, also from an old read of the repo', () => {
    // Act
    const ids = listActions(NEW_REF, unmanaged(), { fetchedAt: '', issue: discussion(901, { readOnly: true }) }, 'oskr814').map((a) => a.id);

    // Assert
    expect(ids).not.toContain('assign');
    expect(ids).not.toContain('close-issue');
  });

  it("keeps a portal request's reason off the issue", async () => {
    // Arrange
    const actions = askReasonForRequest(listActions(ISSUE, gh(), old, 'oskr814'));
    post.mockClear();

    // Act
    await runListed(ENTRY, ISSUE, actions, SESSION, { id: 'discard-work', text: 'Ya no hace falta' }, { post });

    // Assert
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses a comment on it, saying why', async () => {
    // Act
    const commenting = runComment(ENTRY, old, SESSION, 'issue', 'Va con IVA', post);

    // Assert
    await expect(commenting).rejects.toThrow('solo se puede leer');
  });
});
