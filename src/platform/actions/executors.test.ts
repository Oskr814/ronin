import { bodyKeepsWhatItMust } from '@platform/integrations/contract/change-body.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { RunScope } from './catalog.js';
import { withActiveRepo } from '../agents/repo-context.js';
import { FakeCode } from '../integrations/fakes/code.js';
import { FakeIssues } from '../integrations/fakes/issues.js';
import { repoCodeOf, repoIssuesOf } from './testing.js';

// The repo's code integration: the fake, with the run's PR (#7) open; and
// its issues integration, another fake.
const REPO = 'northwind/shoppingcart';
let code: FakeCode;
let issues: FakeIssues;
vi.mock('../integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => repoCodeOf(code, repo) }));
let tracker: FakeIssues | null;
vi.mock('../integrations/registry/issues-of.js', () => ({ issuesOf: async (repo: string) => repoIssuesOf(tracker ?? issues, repo) }));
// Where the tracker doesn't number its issues by repo, the code's GitHub ones (numbered-issues.ts).
vi.mock('../integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: async () => issues }) }));
vi.mock('../agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: REPO, productRepoPath: '/tmp' }),
}));

const change = (number: number) => code.changeRef({ repo: REPO }, number);
const DEV = { id: 'u-dev', login: 'dev' };
const conversation = async (number: number) => (await code.discussion(change(number))).comments.map((c) => c.body);

const answerTableroMention = vi.fn();
vi.mock('../commands/mentions.js', () => ({ answerTableroMention: (...args: unknown[]) => answerTableroMention(...args) }));

const { createIssue, executeAction, rootCheckout, pushRefusal } = await import('./executors.js');
const { replayHeld } = await import('./stage.js');
const { ActionRefused } = await import('./catalog.js');

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd })).stdout.trim();

// GitHub as a bare repo, ronin's shared clone of it, and the run's own
// clone of that one (--shared, as ensureAgentClone makes it), with the PR's
// branch at "start".
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'ronin-exec-'));
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const clone = join(root, 'clone');
  await run('git', ['init', '-q', '--bare', origin]);
  await run('git', ['clone', '-q', origin, repo]);
  for (const [k, v] of [
    ['user.name', 'ronin'],
    ['user.email', 'ronin@example.com'],
  ])
    await git(repo, 'config', k, v);
  await writeFile(join(repo, 'a.txt'), 'base\n');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-qm', 'base');
  await git(repo, 'checkout', '-qb', 'feat/x');
  await writeFile(join(repo, 'a.txt'), 'base\nfeat\n');
  await git(repo, 'commit', '-qam', 'feat');
  await git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/x');
  const startSha = await git(repo, 'rev-parse', 'HEAD');
  await run('git', ['clone', '-q', '--shared', repo, clone]);
  for (const [k, v] of [
    ['user.name', 'agent'],
    ['user.email', 'agent@example.com'],
  ])
    await git(clone, 'config', k, v);
  await git(clone, 'checkout', '-q', '--detach', startSha);
  const scope: RunScope = { prNumber: 7, headRef: 'feat/x', startSha, threads: [{ commentId: 100, threadId: 'PRRT_a' }], triggers: [], allowed: ['git.push'] };
  return { origin, repo, clone, startSha, scope, checkout: rootCheckout(clone, repo) };
}

beforeEach(async () => {
  vi.clearAllMocks();
  code = new FakeCode();
  code.world.push({ repo: REPO }, 'main');
  code.world.push({ repo: REPO }, 'feat/x', { 'src/a.ts': 'a\nb\nc\n' }, { from: 'main' });
  issues = new FakeIssues();
  tracker = null;
  // Issues and changes share the numbers: #1 to #6 are issues.
  for (let i = 0; i < 6; i++) code.world.issue();
  await code.openChange({ project: { repo: REPO }, branch: 'feat/x', base: 'main', title: 'Feat', body: 'Closes #6' });
});

describe('executeAction', () => {
  it('replies in the thread of a comment and resolves it, found by its number, as the connection', async () => {
    const { scope, checkout } = await setup();
    const asked = await code.commentAs(change(7), DEV, '¿Y el cero?', { path: 'src/a.ts', lines: { side: 'head', line: 3 } });
    const commentId = code.commentNumber(asked)!;
    const [listed] = await code.threads(change(7));
    const withThread = { ...scope, threads: [{ commentId, threadId: listed!.ref.id }] };

    await executeAction(withThread, checkout, { name: 'pr.reply', input: { commentId, body: 'Hecho.' } });
    await executeAction(withThread, checkout, { name: 'pr.resolve-thread', input: { commentId } });

    const [thread] = await code.threads(change(7));

    expect(thread!.comments.map((c) => [c.body, c.author])).toEqual([
      ['¿Y el cero?', DEV],
      ['Hecho.', code.actor.identity],
    ]);
    expect(thread!.resolved).toBe(true);
  });

  it('replies to a review comment outside the listed threads in the thread the diff has it in', async () => {
    const { scope, checkout } = await setup();
    const asked = await code.commentAs(change(7), DEV, 'Otro', { path: 'src/a.ts', lines: { side: 'head', line: 1 } });
    const commentId = code.commentNumber(asked)!;

    await executeAction({ ...scope, triggers: [{ id: commentId, kind: 'review' }] }, checkout, { name: 'pr.reply', input: { commentId, body: 'Listo.' } });

    const [thread] = await code.threads(change(7));

    expect(thread!.comments.map((c) => c.body)).toEqual(['Otro', 'Listo.']);
  });

  it('refuses to resolve a thread the PR no longer has', async () => {
    const { scope, checkout } = await setup();

    const resolving = executeAction(scope, checkout, { name: 'pr.resolve-thread', input: { commentId: 100 } });

    await expect(resolving).rejects.toThrow('ya no está en el PR');
  });

  // #501, B6a: the issue of a work of another tracker is commented through its tools.
  it("comments on the run's issue by its number, and on another tracker through the run's tools", async () => {
    const { scope, checkout } = await setup();
    const work = await issues.create({ title: 'Bug', body: '', project: { repo: REPO } }, 'k-9');
    const number = Number(work.ref.id);
    const tools = vi.fn(async () => ({ url: 'https://linear.app/x/c1' }));

    const onTracker = await executeAction({ ...scope, issue: { number }, allowed: ['issue.comment'] }, checkout, {
      name: 'issue.comment',
      input: { body: 'En el issue' },
    });
    const other = await executeAction(
      { ...scope, issue: { number: null }, allowed: ['issue.comment'] },
      checkout,
      { name: 'issue.comment', input: { body: 'En Linear' } },
      { comment: tools },
    );

    expect((await issues.comments(work.ref)).map((c) => [c.body, c.author])).toEqual([['En el issue', issues.actor.identity!.login]]);
    expect(onTracker).toEqual({ url: expect.any(String) });
    expect(tools).toHaveBeenCalledWith('En Linear');
    expect(other).toEqual({ url: 'https://linear.app/x/c1' });
  });

  // #446: a request from the tablero is answered there, never on GitHub.
  it('answers a request from the tablero in it, by its id or as the only thing the run answers', async () => {
    const { scope, checkout } = await setup();
    const asked = { ...scope, triggers: [{ id: 12, kind: 'command' as const }] };

    await executeAction(asked, checkout, { name: 'pr.reply', input: { commentId: 12, body: 'Agregué el test.' } });
    await executeAction(asked, checkout, { name: 'pr.comment', input: { body: 'Y nada más.' } });

    expect(answerTableroMention.mock.calls).toEqual([
      [12, 'Agregué el test.'],
      [12, 'Y nada más.'],
    ]);
    expect(await conversation(7)).toEqual([]);

    // With a mention from GitHub too, a general comment is GitHub's.
    const answered = await executeAction({ ...asked, triggers: [...asked.triggers, { id: 900, kind: 'issue' }] }, checkout, {
      name: 'pr.comment',
      input: { body: 'Hecho.' },
    });

    expect(await conversation(7)).toEqual(['Hecho.']);
    expect(answered).toEqual({ url: expect.stringContaining('/pull/7') });
  });

  it('holds what a run answers on a published pull request until its commit goes out, and sends it then (#1256)', async () => {
    // Arrange
    const { scope, checkout } = await setup();
    const asked = { ...scope, triggers: [{ id: 12, kind: 'command' as const }] };
    const held: unknown[] = [];
    const stage = { commit: vi.fn(), hold: vi.fn(async (h: unknown) => void held.push(h)) };

    // Act
    const reply = await executeAction(asked, checkout, { name: 'pr.reply', input: { commentId: 12, body: 'Agregué el test.' } }, { stage });
    const comment = await executeAction(scope, checkout, { name: 'pr.comment', input: { body: 'Hecho.' } }, { stage });
    const before = { tablero: answerTableroMention.mock.calls.length, github: await conversation(7) };
    await replayHeld(held as never);

    // Assert
    expect([reply, comment]).toEqual([expect.objectContaining({ staged: true }), expect.objectContaining({ staged: true })]);
    expect(before).toEqual({ tablero: 0, github: [] });
    expect(answerTableroMention.mock.calls).toEqual([[12, 'Agregué el test.']]);
    expect(await conversation(7)).toEqual(['Hecho.']);
  });

  it("pushes the clone's amend from the shared repo, through a bundle", async () => {
    const { origin, clone, scope, checkout } = await setup();
    await writeFile(join(clone, 'a.txt'), 'base\nfeat arreglado\n');
    await git(clone, 'commit', '-q', '-a', '--amend', '--no-edit');
    const amended = await git(clone, 'rev-parse', 'HEAD');

    expect(await executeAction(scope, checkout, { name: 'git.push', input: {} })).toEqual({ sha: amended });
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(amended);
  });

  it('in personal mode, refuses a commit without its Ronin-Run trailer and takes it with one (#503)', async () => {
    const { origin, clone, scope, startSha, checkout } = await setup();
    const signed = { ...scope, trailer: 'Ronin-Run: 20261114-fix-issue-10' };
    await writeFile(join(clone, 'a.txt'), 'base\nfeat arreglado\n');
    await git(clone, 'commit', '-q', '-a', '--amend', '-m', 'fix: el total');

    const bare = executeAction(signed, checkout, { name: 'git.push', input: {} });
    await expect(bare).rejects.toThrow('Ronin-Run: 20261114-fix-issue-10');
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(startSha);

    await git(clone, 'commit', '-q', '--amend', '-m', 'fix: el total\n\nRonin-Run: 20261114-fix-issue-10');
    const pushed = await executeAction(signed, checkout, { name: 'git.push', input: {} });

    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(pushed.sha);
  });

  // A PR whose head is resolve-conflicts' merge: the commits it brought from
  // the base aren't ronin's and have no trailer; only the amended one counts.
  it('takes an amend of a merge with its trailer, without asking it of what the merge brought', async () => {
    const { origin, repo, clone, scope, checkout } = await setup();
    const trailer = 'Ronin-Run: 20261118-fix-comments-external-499';
    await git(repo, 'checkout', '-q', '-b', 'base', 'HEAD~1');
    await writeFile(join(repo, 'c.txt'), 'de la base\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-qm', 'algo de la base, sin trailer');
    await git(repo, 'checkout', '-q', 'feat/x');
    await git(repo, 'merge', '-q', '--no-ff', 'base', '-m', `Merge base en feat/x\n\n${trailer}`);
    await git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/x');
    const merge = await git(repo, 'rev-parse', 'HEAD');
    await git(clone, 'fetch', '-q', 'origin');
    await git(clone, 'checkout', '-q', '--detach', merge);
    await writeFile(join(clone, 'a.txt'), 'base\nfeat ajustado\n');
    await git(clone, 'commit', '-q', '-a', '--amend', '-m', `Merge base en feat/x\n\n${trailer}`);

    const pushed = await executeAction({ ...scope, startSha: merge, trailer }, checkout, { name: 'git.push', input: {} });

    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(pushed.sha);
  });

  it('refuses a new commit on top, even after the action was validated', async () => {
    const { origin, clone, scope, startSha, checkout } = await setup();
    await writeFile(join(clone, 'b.txt'), 'otro\n');
    await git(clone, 'add', '.');
    await git(clone, 'commit', '-qm', 'nuevo');

    await expect(executeAction(scope, checkout, { name: 'git.push', input: {} })).rejects.toBeInstanceOf(ActionRefused);
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(startSha);
  });

  it('tells the agent when someone else pushed meanwhile, and leaves their work', async () => {
    const { origin, repo, clone, scope, checkout } = await setup();
    await writeFile(join(repo, 'a.txt'), 'base\nde una persona\n');
    await git(repo, 'commit', '-qam', 'persona');
    await git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/x');
    const theirs = await git(repo, 'rev-parse', 'HEAD');
    await git(repo, 'fetch', '-q', 'origin');
    await writeFile(join(clone, 'a.txt'), 'base\nfeat arreglado\n');
    await git(clone, 'commit', '-q', '-a', '--amend', '--no-edit');

    await expect(executeAction(scope, checkout, { name: 'git.push', input: {} })).rejects.toThrow('alguien subió otro commit');
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(theirs);
  });

  it("passes on GitHub's own reason when the remote refuses the push", async () => {
    const { origin, clone, scope, startSha, checkout } = await setup();
    await writeFile(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await writeFile(join(clone, 'a.txt'), 'base\nfeat arreglado\n');
    await git(clone, 'commit', '-q', '-a', '--amend', '--no-edit');

    const push = executeAction(scope, checkout, { name: 'git.push', input: {} });

    await expect(push).rejects.toThrow('GitHub rechazó la subida: pre-receive hook declined');
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(startSha);
  });
});

describe('pr.update-body', () => {
  const current = 'Closes #228\n\n## Qué cambió\nAntes.\n\n<!-- ronin:help -->\n<sub>ayuda</sub>\n';

  it('keeps the issue link and the help footer', () => {
    expect(bodyKeepsWhatItMust(current, 'Closes #228\n\n## Qué cambió\nDespués.\n\n<!-- ronin:help -->\n<sub>ayuda</sub>')).toBeNull();
    expect(bodyKeepsWhatItMust(current, '## Qué cambió\nDespués.\n\n<!-- ronin:help -->\n<sub>ayuda</sub>')).toContain('Closes #228');
    expect(bodyKeepsWhatItMust(current, 'Closes #228\n\nDespués.\n\n<!-- ronin:help -->\n<sub>otra</sub>')).toContain('ronin:help');
    expect(bodyKeepsWhatItMust('Sin issue ni pie', 'Otra cosa')).toBeNull();
  });

  it("keeps the work's reference ronin put on top", () => {
    const withRef = 'Fixes ENG-12 <!-- ronin:work -->\n\n## Qué cambió\nAntes.';

    expect(bodyKeepsWhatItMust(withRef, 'Fixes ENG-12 <!-- ronin:work -->\n\n## Qué cambió\nDespués.')).toBeNull();
    expect(bodyKeepsWhatItMust(withRef, '## Qué cambió\nDespués.')).toContain('Fixes ENG-12');
  });

  it('closes no issue the current one does not', () => {
    expect(bodyKeepsWhatItMust('Parte de #9\n\nAntes.', 'Closes #9\n\nDespués.')).toContain('#9');
    expect(bodyKeepsWhatItMust(current, 'Closes #228\n\nY fixes #3\n\n<!-- ronin:help -->\n<sub>ayuda</sub>')).toContain('#3');
  });

  it('saves it only when it does', async () => {
    const { scope, checkout } = await setup();
    await code.updateChange(change(7), { body: current });

    await expect(executeAction(scope, checkout, { name: 'pr.update-body', input: { body: 'Todo nuevo' } })).rejects.toBeInstanceOf(ActionRefused);
    expect((await code.getChange(change(7))).body).toBe(current);

    const next = 'Closes #228\n\n## Qué cambió\nDespués.\n\n<!-- ronin:help -->\n<sub>ayuda</sub>';
    await executeAction(scope, checkout, { name: 'pr.update-body', input: { body: next } });

    expect((await code.getChange(change(7))).body).toBe(next);
  });
});

describe('git.push on its own branch', () => {
  // A new branch for a slice: built on origin's main, nothing on origin yet.
  async function ownBranch() {
    const t = await setup();
    const base = await git(t.repo, 'rev-parse', 'origin/main').catch(async () => {
      await git(t.repo, 'push', '-q', 'origin', 'HEAD~1:refs/heads/main');
      await git(t.repo, 'fetch', '-q', 'origin');
      return git(t.repo, 'rev-parse', 'origin/main');
    });
    await git(t.clone, 'fetch', '-q', 'origin');
    await git(t.clone, 'checkout', '-q', '-B', 'ronin/9/slice-1', base);
    const scope: RunScope = {
      ...t.scope,
      headRef: 'ronin/9/slice-1',
      startSha: base,
      push: { mode: 'branch', baseSha: base, remoteSha: null },
      allowed: ['git.push', 'pr.create'],
      pr: { base: 'main', draft: false },
    };
    return { ...t, base, scope };
  }

  it('pushes whatever it built on its base, and only if the branch is still as it found it', async () => {
    const { origin, clone, scope, checkout } = await ownBranch();
    await writeFile(join(clone, 'b.txt'), 'uno\n');
    await git(clone, 'add', '.');
    await git(clone, 'commit', '-qm', 'slice');
    const head = await git(clone, 'rev-parse', 'HEAD');

    expect(await executeAction(scope, checkout, { name: 'git.push', input: {} })).toEqual({ sha: head });
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(head);

    // The scope still says the branch wasn't there: a second push, with
    // something on origin it didn't account for, is refused.
    await writeFile(join(clone, 'b.txt'), 'dos\n');
    await git(clone, 'commit', '-qam', 'otra');
    await expect(executeAction(scope, checkout, { name: 'git.push', input: {} })).rejects.toThrow('alguien subió otro commit');
  });

  it('refuses a branch rebuilt somewhere other than its base', async () => {
    const { clone, scope, checkout, startSha } = await ownBranch();
    await git(clone, 'checkout', '-q', '--orphan', 'otra');
    await writeFile(join(clone, 'c.txt'), 'x\n');
    await git(clone, 'add', '.');
    await git(clone, 'commit', '-qm', 'sin base');
    expect(startSha).toBeTruthy();
    await expect(executeAction(scope, checkout, { name: 'git.push', input: {} })).rejects.toBeInstanceOf(ActionRefused);
  });

  it('opens the PR only once the branch is on origin, through the code integration with the base ronin chose', async () => {
    const { clone, scope, checkout } = await ownBranch();
    const pr = { name: 'pr.create' as const, input: { title: 'Slice 1', body: 'Closes #9\n\nCuerpo' } };
    await expect(executeAction(scope, checkout, pr)).rejects.toThrow('súbela con git.push');

    await writeFile(join(clone, 'b.txt'), 'uno\n');
    await git(clone, 'add', '.');
    await git(clone, 'commit', '-qm', 'slice');
    await executeAction(scope, checkout, { name: 'git.push', input: {} });
    code.world.push({ repo: REPO }, 'ronin/9/slice-1', { 'b.txt': 'uno\n' });

    const opened = await executeAction({ ...scope, pr: { ...scope.pr!, draft: true } }, checkout, pr);

    expect(opened).toEqual({ number: 8, url: expect.stringContaining('/pull/8') });
    expect(await code.getChange(change(8))).toMatchObject({
      branch: 'ronin/9/slice-1',
      base: 'main',
      title: 'Slice 1',
      body: 'Closes #9\n\nCuerpo',
      draft: true,
    });
  });

  it("opens the PR of a work's task through the run, which ties it to its work", async () => {
    const { clone, scope, checkout } = await ownBranch();
    await writeFile(join(clone, 'b.txt'), 'uno\n');
    await git(clone, 'add', '.');
    await git(clone, 'commit', '-qm', 'slice');
    await executeAction(scope, checkout, { name: 'git.push', input: {} });
    const openChange = vi.fn(async () => ({ number: 52, url: 'https://github.com/northwind/shoppingcart/pull/52' }));
    const direct = vi.spyOn(code, 'openChange');

    const opened = await executeAction(scope, checkout, { name: 'pr.create', input: { title: 'Slice 1', body: 'Cuerpo' } }, { openChange });

    expect(opened).toEqual({ number: 52, url: 'https://github.com/northwind/shoppingcart/pull/52' });
    expect(openChange).toHaveBeenCalledWith({ title: 'Slice 1', body: 'Cuerpo' });
    expect(direct).not.toHaveBeenCalled();
  });
});

describe('a change staged for ronin to publish (#1220)', () => {
  async function staged() {
    const t = await setup();
    await git(t.repo, 'push', '-q', 'origin', 'HEAD~1:refs/heads/main');
    await git(t.repo, 'fetch', '-q', 'origin');
    const base = await git(t.repo, 'rev-parse', 'origin/main');
    await git(t.clone, 'fetch', '-q', 'origin');
    await git(t.clone, 'checkout', '-q', '-B', 'ronin/9/slice-1', base);
    const scope: RunScope = {
      ...t.scope,
      headRef: 'ronin/9/slice-1',
      startSha: base,
      push: { mode: 'branch', baseSha: base, remoteSha: null },
      allowed: ['git.push', 'pr.create'],
      pr: { base: 'main', draft: false },
    };
    let commit: unknown = null;
    let pr: unknown = null;
    const stage = {
      commit: vi.fn(async (c: unknown) => void (commit = c)),
      change: vi.fn(async (c: unknown) => (commit ? ((pr = c), true) : false)),
    };
    return { ...t, scope, stage, kept: () => ({ commit, pr }) };
  }

  it('keeps the commit in ronin’s repo and its PR in ronin, and sends nothing to the repository', async () => {
    // Arrange
    const { origin, repo, clone, scope, checkout, stage, kept } = await staged();
    const ask = { name: 'pr.create' as const, input: { title: 'Parte 1', body: 'Cuerpo' } };
    const refused = executeAction(scope, checkout, ask, { stage });
    await expect(refused).rejects.toThrow('primero sube el commit con git.push');
    await writeFile(join(clone, 'b.txt'), 'uno\n');
    await git(clone, 'add', '.');
    await git(clone, 'commit', '-qm', 'parte');
    const head = await git(clone, 'rev-parse', 'HEAD');
    const opened = vi.spyOn(code, 'openChange');

    // Act
    const pushed = await executeAction(scope, checkout, { name: 'git.push', input: {} }, { stage });
    const asked = await executeAction(scope, checkout, ask, { stage });

    // Assert
    expect(pushed).toMatchObject({ sha: head, staged: true });
    expect(asked).toMatchObject({ staged: true });
    expect(await git(repo, 'rev-parse', 'refs/ronin/staged/ronin/9/slice-1')).toBe(head);
    expect(await git(origin, 'branch', '--list', 'ronin/9/slice-1')).toBe('');
    expect(kept()).toEqual({ commit: { sha: head, branch: 'ronin/9/slice-1', lease: null }, pr: { title: 'Parte 1', body: 'Cuerpo' } });
    expect(opened).not.toHaveBeenCalled();
  });
});

describe('the fixes on a staged change (#1220)', () => {
  it("change its description where it's staged, keeping what it must, and refuse it before there's one", async () => {
    // Arrange
    const { scope, checkout } = await setup();
    const fixes: RunScope = { ...scope, prNumber: undefined, allowed: ['pr.update-body', 'git.push'] };
    let body: string | null = null;
    const stage = { commit: vi.fn(), change: vi.fn(async (c: { body: string }) => ((body = c.body), true)), body: async () => body };
    const describe = (text: string) => executeAction(fixes, checkout, { name: 'pr.update-body', input: { body: text } }, { stage });
    const updated = vi.spyOn(code, 'updateChange');
    await expect(describe('Cuerpo')).rejects.toThrow('todavía no tiene un PR');
    body = 'Cuerpo';

    // Act
    const done = await describe('Cuerpo\n\n## Preguntas');
    const closing = describe('Closes #3\n\nCuerpo');

    // Assert
    expect(done).toEqual({ staged: true });
    expect(body).toBe('Cuerpo\n\n## Preguntas');
    await expect(closing).rejects.toThrow('no puede cerrar issues');
    expect(updated).not.toHaveBeenCalled();
  });
});

describe('git.push fast-forward', () => {
  it('pushes new commits on top, and refuses rewriting what was there', async () => {
    const { origin, clone, scope: base, checkout } = await setup();
    const scope: RunScope = { ...base, push: { mode: 'fast-forward' } };
    await writeFile(join(clone, 'a.txt'), 'base\nfeat\nmás\n');
    await git(clone, 'commit', '-qam', 'cambio del spec');
    const head = await git(clone, 'rev-parse', 'HEAD');
    expect(await executeAction(scope, checkout, { name: 'git.push', input: {} })).toEqual({ sha: head });
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(head);

    const { clone: clone2, scope: base2, checkout: checkout2 } = await setup();
    await writeFile(join(clone2, 'a.txt'), 'reescrito\n');
    await git(clone2, 'commit', '-q', '-a', '--amend', '--no-edit');
    await expect(executeAction({ ...base2, push: { mode: 'fast-forward' } }, checkout2, { name: 'git.push', input: {} })).rejects.toThrow(
      'solo commits nuevos',
    );
  });
});

describe('issue actions', () => {
  it("replaces or appends to the run's issue body as the run allows", async () => {
    const { checkout, scope } = await setup();
    const work = await issues.create({ title: 'Spike', body: 'Lo de antes\n', project: { repo: REPO } }, 'k-1');
    const number = Number(work.ref.id);
    const body = async () => (await issues.get(work.ref)).body;

    await executeAction({ ...scope, issue: { number, body: 'append' } }, checkout, { name: 'issue.update-body', input: { body: '## Spike\nHallazgos' } });
    const appended = await body();
    await executeAction({ ...scope, issue: { number, body: 'replace' } }, checkout, {
      name: 'issue.update-body',
      input: { body: '- [ ] Slice 1: algo — PR: _pending_' },
    });
    const replaced = await body();

    expect(appended).toBe('Lo de antes\n\n## Spike\nHallazgos');
    expect(replaced).toBe('- [ ] Slice 1: algo — PR: _pending_');
  });

  it("writes nothing on the code's GitHub where the tracker does not number its issues by repo (#1294)", async () => {
    const { checkout, scope } = await setup();
    const work = await issues.create({ title: 'Spike', body: 'Antes', project: { repo: REPO } }, 'k-1');
    tracker = new FakeIssues({ connectionId: 'conn-linear' });
    Object.assign(tracker, { workRef: undefined });

    const change = executeAction({ ...scope, issue: { number: Number(work.ref.id), body: 'replace' } }, checkout, {
      name: 'issue.update-body',
      input: { body: 'Después' },
    });

    await expect(change).rejects.toThrow('no están en GitHub Issues');
    expect((await issues.get(work.ref)).body).toBe('Antes');
  });
});

describe('git.push from a worktree', () => {
  // A runner without agent users works in worktrees, whose .git is a file.
  it('writes its bundle where git keeps the worktree, and pushes', async () => {
    const { origin, repo, startSha, scope } = await setup();
    const wt = join(repo, '..', 'wt');
    await git(repo, 'worktree', 'add', '-q', '--detach', wt, startSha);
    await writeFile(join(wt, 'a.txt'), 'base\nfeat desde un worktree\n');
    await git(wt, 'commit', '-q', '-a', '--amend', '--no-edit');
    const amended = await git(wt, 'rev-parse', 'HEAD');

    expect(await executeAction(scope, rootCheckout(wt, repo), { name: 'git.push', input: {} })).toEqual({ sha: amended });
    expect(await git(origin, 'rev-parse', 'refs/heads/feat/x')).toBe(amended);
  });
});

describe('the bitácora (#442)', () => {
  const scope: RunScope = { startSha: 'abc123', threads: [], triggers: [], allowed: ['knowledge.show', 'knowledge.learn'] };
  const checkout = rootCheckout('/tmp', '/tmp');

  it('asks the run’s bitácora, on the commit the run started from', async () => {
    const knowledge = { show: vi.fn(async () => ({ bitacoras: [] })), learn: vi.fn(async () => ({ guardado: {} })) };
    expect(await executeAction(scope, checkout, { name: 'knowledge.show', input: { bitacora: 'repo', ids: ['Z1'] } }, { knowledge })).toEqual({
      bitacoras: [],
    });
    expect(knowledge.show).toHaveBeenCalledWith('abc123', 'repo', ['Z1']);
    await executeAction(
      scope,
      checkout,
      { name: 'knowledge.learn', input: { bitacora: 'backoffice', usadas: ['S1'], zonas: [], pantallas: [], trampas: [], borrar: [] } },
      { knowledge },
    );
    expect(knowledge.learn).toHaveBeenCalledWith('abc123', 'backoffice', { usadas: ['S1'], zonas: [], pantallas: [], trampas: [], borrar: [] });
  });

  it('refuses it in a run that has none', async () => {
    await expect(executeAction(scope, checkout, { name: 'knowledge.show', input: { ids: [] } })).rejects.toThrow(ActionRefused);
  });
});

describe('tasks.set (#501, B3)', () => {
  const scope: RunScope = { threads: [], triggers: [], allowed: ['tasks.set'] };
  const checkout = rootCheckout('/tmp', '/tmp');

  it("hands the plan's slices to the run, which leaves them in the model", async () => {
    const tasks = vi.fn(async () => {});
    const slices = [
      { title: 'La tabla', body: null, dependsOn: [] },
      { title: 'La pantalla', body: 'Lista los pedidos.', dependsOn: [1] },
    ];

    expect(await executeAction(scope, checkout, { name: 'tasks.set', input: { slices } }, { tasks })).toEqual({});
    expect(tasks).toHaveBeenCalledWith(slices);
  });

  it("refuses it in a run that doesn't plan", async () => {
    await expect(executeAction(scope, checkout, { name: 'tasks.set', input: { slices: [{ title: 'La tabla', body: null, dependsOn: [] }] } })).rejects.toThrow(
      ActionRefused,
    );
  });
});

describe('issue.create (#458)', () => {
  const checkout = rootCheckout('/tmp', '/tmp');
  const scope = (over: Partial<RunScope> = {}): RunScope => ({
    prNumber: 42,
    threads: [],
    triggers: [{ id: 300, kind: 'review' }],
    newIssues: { max: 2 },
    allowed: ['issue.create'],
    ...over,
  });
  const input = { title: 'Backoffice: roles', body: 'Contexto', assignRonin: false };
  const run = (s: RunScope, over: Partial<typeof input & { fromCommentId: number }> = {}) =>
    withActiveRepo({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp' }, () =>
      executeAction(s, checkout, { name: 'issue.create', input: { ...input, ...over } }, { openIssue }),
    );
  // As domains/model/run-issue.ts does with GitHub Issues.
  const openIssue = vi.fn(async ({ title, body }: { title: string; body: string; assignRonin: boolean }) => {
    const issue = await createIssue(body, title);

    return { ...issue, key: `#${issue.number}` };
  });

  it('opens it as ronin, saying which PR and comment it came from', async () => {
    const opened = await run(scope());

    const [work] = await issues.openWorks({ project: { repo: REPO } });

    expect(opened).toEqual({ issue: '#1', url: work!.url });
    expect(work).toMatchObject({
      title: 'Backoffice: roles',
      body: 'Contexto\n\n---\nSurgió en [#42](https://github.com/northwind/shoppingcart/pull/42), en [este comentario](https://github.com/northwind/shoppingcart/pull/42#discussion_r300).',
      author: issues.actor.identity,
    });
  });

  it('passes on whether ronin takes it; one asked for from the tablero has no comment on GitHub', async () => {
    openIssue.mockClear();
    const asked = scope({ triggers: [{ id: 5, kind: 'command' }], newIssues: { max: 2 } });

    await run(asked);
    await run(asked, { assignRonin: true });

    const works = await issues.openWorks({ project: { repo: REPO } });
    const footer = 'Surgió en [#42](https://github.com/northwind/shoppingcart/pull/42).';
    expect(works.map((w) => w.body)).toEqual(Array(2).fill(`Contexto\n\n---\n${footer}`));
    expect(openIssue.mock.calls.map(([issue]) => issue.assignRonin)).toEqual([false, true]);
  });

  it('gives the key of one opened in another tracker', async () => {
    openIssue.mockResolvedValueOnce({ key: 'ENG-12', url: 'https://linear.app/x/issue/ENG-12' } as never);

    const opened = await run(scope());

    expect(opened).toEqual({ issue: 'ENG-12', url: 'https://linear.app/x/issue/ENG-12' });
  });

  it('stops at the run’s limit', async () => {
    const s = scope();
    await run(s);
    await run(s);
    await expect(run(s)).rejects.toThrow('el máximo');
  });
});

describe('pushRefusal', () => {
  it('reads only a lease failure as someone else pushing', () => {
    expect(pushRefusal(' ! [rejected]        abc -> feat/x (stale info)')).toContain('alguien subió otro commit');
    expect(pushRefusal(' ! [rejected]        abc -> feat/x (fetch first)')).toContain('alguien subió otro commit');
  });

  it("tells the agent a workflow change needs a permission ronin's token lacks", () => {
    const stderr =
      ' ! [remote rejected] abc -> ronin/12/slice-1 (refusing to allow an OAuth App to create or update workflow `.github/workflows/deploy.yml` without `workflow` scope)\nerror: failed to push some refs';

    const refusal = pushRefusal(stderr);

    expect(refusal).toContain('.github/workflows/');
    expect(refusal).toContain('needs-info');
    expect(refusal).not.toContain('alguien subió otro commit');
  });

  it('leaves any other failure alone', () => {
    expect(pushRefusal('fatal: unable to access: Could not resolve host')).toBeNull();
  });
});

describe('work.propose (#839)', () => {
  const scope: RunScope = { threads: [], triggers: [], allowed: ['work.propose'], startSha: 'abc' };
  const input = {
    files: ['src/total.ts'],
    creates: { screen: false, route: false, endpoint: false },
    schema: false,
    dependencies: [],
    integrations: [],
    approach: 'Sumar el IVA',
    found: true,
  };
  const checkout = (status: string, head = 'abc') => ({ dir: '/tmp', repo: '/tmp', git: async (args: string[]) => (args[0] === 'status' ? status : head) });

  it('leaves the proposal in the work, before the code', async () => {
    const propose = vi.fn(async () => {});

    expect(await executeAction(scope, checkout(''), { name: 'work.propose', input }, { propose })).toEqual({});

    expect(propose).toHaveBeenCalledWith({ ...input, ruleDefined: true });
  });

  it.each([
    ['with changes in the checkout', checkout(' M src/total.ts')],
    ['after a commit', checkout('', 'def')],
  ])('refuses it %s: it would only describe the code', async (_, at) => {
    const propose = vi.fn(async () => {});

    await expect(executeAction(scope, at, { name: 'work.propose', input }, { propose })).rejects.toThrow('antes del código');

    expect(propose).not.toHaveBeenCalled();
  });

  it("refuses it in a run that doesn't propose", async () => {
    await expect(executeAction(scope, checkout(''), { name: 'work.propose', input })).rejects.toThrow(ActionRefused);
  });
});

describe('finding.confirm (#1470)', () => {
  const scope: RunScope = { prNumber: 7, threads: [], triggers: [], allowed: ['finding.confirm'] };
  const action = { name: 'finding.confirm' as const, input: { finding: { title: 'Un cupón vencido se aplica' } } };

  it('hands the finding to the review, and says whether it was shown', async () => {
    const confirm = vi.fn(async () => ({ shown: true }));

    expect(await executeAction(scope, rootCheckout('/tmp', '/tmp'), action, { confirm })).toEqual({ shown: true });

    expect(confirm).toHaveBeenCalledWith(action.input.finding);
  });

  it('refuses it in a run that shows none', async () => {
    await expect(executeAction(scope, rootCheckout('/tmp', '/tmp'), action)).rejects.toThrow(ActionRefused);
  });
});
