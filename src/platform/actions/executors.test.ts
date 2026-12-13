import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { RunScope } from './catalog.js';
import { withActiveRepo } from '../agents/repo-context.js';
import { config } from '../config/config.js';
import { FakeCode } from '../integrations/fakes/code.js';
import { repoCodeOf } from './testing.js';

const getIssueBody = vi.fn();
const setIssueBody = vi.fn();
const createIssue = vi.fn(async (..._args: unknown[]) => ({ number: 77, url: 'https://github.com/o/r/issues/77' }));
vi.mock('../github/github.js', () => ({
  createIssue: (...args: unknown[]) => createIssue(...args),
  getIssueBody: (...args: unknown[]) => getIssueBody(...args),
  setIssueBody: (...args: unknown[]) => setIssueBody(...args),
}));

// The repo's code integration: the fake, with the run's PR (#7) open.
const REPO = 'northwind/shoppingcart';
let code: FakeCode;
vi.mock('../integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => repoCodeOf(code, repo) }));
vi.mock('../agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: REPO, productRepoPath: '/tmp' }),
}));

const change = (number: number) => code.changeRef({ repo: REPO }, number);
const conversation = async (number: number) => (await code.discussion(change(number))).comments.map((c) => c.body);

const queueLinearAssignment = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../linear/linear-assign.js', () => ({ queueLinearAssignment: (...args: unknown[]) => queueLinearAssignment(...args) }));

const answerTableroMention = vi.fn();
vi.mock('../commands/mentions.js', () => ({ answerTableroMention: (...args: unknown[]) => answerTableroMention(...args) }));

const { executeAction, rootCheckout, bodyKeepsWhatItMust, pushRefusal } = await import('./executors.js');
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
  code.world.push({ repo: REPO }, 'feat/x');
  // Issues and changes share the numbers: #1 to #6 are issues.
  for (let i = 0; i < 6; i++) code.world.issue();
  await code.openChange({ project: { repo: REPO }, branch: 'feat/x', base: 'main', title: 'Feat', body: 'Closes #6' });
});

describe('executeAction', () => {
  it('replies in the thread and resolves it by its GraphQL id, as the connection', async () => {
    const { scope, checkout } = await setup();
    const reply = vi.spyOn(code, 'reply').mockResolvedValue({ connectionId: code.connectionId, kind: 'comment', id: 'c' });
    const resolveThread = vi.spyOn(code, 'resolveThread').mockResolvedValue();
    const thread = { connectionId: code.connectionId, kind: 'thread', id: 'thread:PRRT_a' };

    await executeAction(scope, checkout, { name: 'pr.reply', input: { commentId: 100, body: 'Hecho.' } });
    await executeAction(scope, checkout, { name: 'pr.resolve-thread', input: { commentId: 100 } });

    expect(reply).toHaveBeenCalledWith(change(7), thread, 'Hecho.', null);
    expect(resolveThread).toHaveBeenCalledWith(change(7), thread, true, null);
  });

  // #986: the review hands the threads over by their contract ref.
  it("takes a thread by its contract ref as well as by GitHub's node id", async () => {
    const { scope, checkout } = await setup();
    const reply = vi.spyOn(code, 'reply').mockResolvedValue({ connectionId: code.connectionId, kind: 'comment', id: 'c' });
    const resolveThread = vi.spyOn(code, 'resolveThread').mockResolvedValue();
    const byRef = { ...scope, threads: [{ commentId: 100, threadId: 'thread:PRRT_a' }] };
    const thread = { connectionId: code.connectionId, kind: 'thread', id: 'thread:PRRT_a' };

    await executeAction(byRef, checkout, { name: 'pr.reply', input: { commentId: 100, body: 'Hecho.' } });
    await executeAction(byRef, checkout, { name: 'pr.resolve-thread', input: { commentId: 100 } });

    expect(reply).toHaveBeenCalledWith(change(7), thread, 'Hecho.', null);
    expect(resolveThread).toHaveBeenCalledWith(change(7), thread, true, null);
  });

  it('replies to a review comment outside the listed threads in the thread the diff has it in', async () => {
    const { scope, checkout } = await setup();
    const asked = { ...scope, triggers: [{ id: 300, kind: 'review' as const }] };
    const thread = { connectionId: code.connectionId, kind: 'thread', id: 'thread:PRRT_b' };
    const onDiff = { ref: { connectionId: code.connectionId, kind: 'comment', id: 'review-comment:300' } };
    vi.spyOn(code, 'discussion').mockResolvedValue({ comments: [], reviews: [], threads: [{ ref: thread, comments: [onDiff] }] } as never);
    const reply = vi.spyOn(code, 'reply').mockResolvedValue({ connectionId: code.connectionId, kind: 'comment', id: 'c' });

    await executeAction(asked, checkout, { name: 'pr.reply', input: { commentId: 300, body: 'Listo.' } });

    expect(reply).toHaveBeenCalledWith(change(7), thread, 'Listo.', null);
  });

  // #501, B6a: the issue of a work of another tracker is commented through its tools.
  it("comments on the run's issue on GitHub by its number, and on another tracker through the run's tools", async () => {
    const { scope, checkout } = await setup();
    const tools = vi.fn(async () => ({ url: 'https://linear.app/x/c1' }));
    const comment = vi
      .spyOn(code, 'comment')
      .mockResolvedValue({ connectionId: code.connectionId, kind: 'comment', id: '9', url: 'https://github.com/x/y/issues/9#c' });

    const onGithub = await executeAction({ ...scope, issue: { number: 9 }, allowed: ['issue.comment'] }, checkout, {
      name: 'issue.comment',
      input: { body: 'En GitHub' },
    });
    const other = await executeAction(
      { ...scope, issue: { number: null }, allowed: ['issue.comment'] },
      checkout,
      { name: 'issue.comment', input: { body: 'En Linear' } },
      { comment: tools },
    );

    expect(comment).toHaveBeenCalledWith(change(9), 'En GitHub', expect.any(String), undefined, { firstTry: true });
    expect(onGithub).toEqual({ url: 'https://github.com/x/y/issues/9#c' });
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
  it("comments on the run's issue, and replaces or appends to its body as the run allows", async () => {
    const { checkout, scope } = await setup();
    getIssueBody.mockResolvedValue('Lo de antes\n');
    await executeAction({ ...scope, issue: { number: 9, body: 'append' } }, checkout, { name: 'issue.update-body', input: { body: '## Spike\nHallazgos' } });
    expect(setIssueBody).toHaveBeenLastCalledWith(9, 'Lo de antes\n\n## Spike\nHallazgos');
    await executeAction({ ...scope, issue: { number: 9, body: 'replace' } }, checkout, {
      name: 'issue.update-body',
      input: { body: '- [ ] Slice 1: algo — PR: _pending_' },
    });
    expect(setIssueBody).toHaveBeenLastCalledWith(9, '- [ ] Slice 1: algo — PR: _pending_');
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

    expect(await executeAction(scope, checkout, { name: 'tasks.set', input: { slices: ['La tabla', 'La pantalla'] } }, { tasks })).toEqual({});
    expect(tasks).toHaveBeenCalledWith(['La tabla', 'La pantalla']);
  });

  it("refuses it in a run that doesn't plan", async () => {
    await expect(executeAction(scope, checkout, { name: 'tasks.set', input: { slices: ['La tabla'] } })).rejects.toThrow(ActionRefused);
  });
});

describe('issue.create (#458)', () => {
  const checkout = rootCheckout('/tmp', '/tmp');
  const scope = (over: Partial<RunScope> = {}): RunScope => ({
    prNumber: 42,
    threads: [],
    triggers: [{ id: 300, kind: 'review' }],
    newIssues: { max: 2, fromIssue: 40 },
    allowed: ['issue.create'],
    ...over,
  });
  const input = { title: 'Backoffice: roles', body: 'Contexto', assignRonin: false };
  const run = (s: RunScope, over: Partial<typeof input & { fromCommentId: number }> = {}) =>
    withActiveRepo({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp' }, () =>
      executeAction(s, checkout, { name: 'issue.create', input: { ...input, ...over } }),
    );

  it('opens it as ronin, saying which PR and comment it came from, into the Linear project of the PR’s issue', async () => {
    expect(await run(scope())).toEqual({ number: 77, url: 'https://github.com/o/r/issues/77' });
    expect(createIssue).toHaveBeenLastCalledWith(
      'Backoffice: roles',
      'Contexto\n\n---\nSurgió en #42, en [este comentario](https://github.com/northwind/shoppingcart/pull/42#discussion_r300).',
      [],
    );
    expect(queueLinearAssignment).toHaveBeenLastCalledWith({ number: 77, fromIssue: 40 });
  });

  it('hands it to ronin in the model only when asked, never by assigning it (#838); one asked for from the tablero has no comment on GitHub', async () => {
    const handOver = vi.fn(async () => {});
    const ask = (assignRonin: boolean) =>
      withActiveRepo({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp' }, () =>
        executeAction(
          scope({ triggers: [{ id: 5, kind: 'command' }], newIssues: { max: 2 } }),
          checkout,
          { name: 'issue.create', input: { ...input, assignRonin } },
          { handOver },
        ),
      );

    await ask(false);
    await ask(true);

    expect(createIssue).toHaveBeenLastCalledWith('Backoffice: roles', 'Contexto\n\n---\nSurgió en #42, a pedido desde el tablero de ronin.', []);
    expect(handOver).toHaveBeenCalledTimes(1);
    expect(handOver).toHaveBeenCalledWith(77);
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
