import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StagedChange } from '@domains/model/staged.js';
import type { TrackingIssue } from '@domains/model/types.js';

// ronin publishes what a task's run staged (#1220): GitHub as a bare repo,
// and ronin's clone of it with the staged commit under its ref.

let repoPath = '';
vi.mock('@platform/agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: repoPath }),
}));
const openChange = vi.fn(async (..._args: unknown[]) => ({ number: 52, url: 'https://github.com/northwind/shoppingcart/pull/52' }));
vi.mock('@domains/model/writes.js', () => ({ modelWrites: () => ({ openChange }) }));
const dropStaged = vi.fn(async (..._args: unknown[]) => {});
const model = vi.hoisted(() => ({ staged: [] as unknown[], after: null as unknown }));
vi.mock('@domains/model/staged.js', async (importOriginal) => ({
  reviewDue: (await importOriginal<typeof import('@domains/model/staged.js')>()).reviewDue,
  presentationDue: (await importOriginal<typeof import('@domains/model/staged.js')>()).presentationDue,
  dropStaged: (...args: unknown[]) => dropStaged(...args),
  stagedFor: async () => model.staged,
  stagedById: async () => model.after,
}));
const reviewStaged = vi.fn(async (..._args: unknown[]) => {});
const recordStagedReview = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/review/internal.js', () => ({
  reviewStaged: (...args: unknown[]) => reviewStaged(...args),
  recordStagedReview: (...args: unknown[]) => recordStagedReview(...args),
}));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const notifyBlocker = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ notifyBlocker: (...args: unknown[]) => notifyBlocker(...args) }));
const setState = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../work.js', () => ({
  setState: (...args: unknown[]) => setState(...args),
  targetOf: (i: TrackingIssue) => i.number,
  keyOf: (i: TrackingIssue) => `northwind/shoppingcart#${i.number}`,
  taskIssueOf: (i: TrackingIssue) => ({ number: i.number, branch: i.number }),
}));
// Its spec, if any, is in the repo: none approved in ronin (#1141).
vi.mock('./approved-specs.js', () => ({ askedOfPart: async () => ({}) }));
// Whether it goes on without a person's review (#1450): not, unless a test says.
const aloneOf = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock('./alone.js', () => ({ aloneOf: (...args: unknown[]) => aloneOf(...args) }));

const presentStaged = vi.fn(async (..._args: unknown[]) => {});
const keepStagedPresentation = vi.fn(async (..._args: unknown[]) => {});
const keepStagedFindings = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/review/present/staged.js', () => ({
  keepStagedFindings: (...args: unknown[]) => keepStagedFindings(...args),
  presentStaged: (...args: unknown[]) => presentStaged(...args),
  keepStagedPresentation: (...args: unknown[]) => keepStagedPresentation(...args),
}));
const replayHeld = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/actions/stage.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  replayHeld: (...args: unknown[]) => replayHeld(...args),
}));
const followUp = vi.fn(async (_db: unknown, a: { said: { fixed: string[] } }) => ({ fixed: a.said.fixed, still: [] }));
vi.mock('@domains/review/findings/store.js', () => ({ followUp: (db: unknown, a: { said: { fixed: string[] } }) => followUp(db, a) }));
const presentOwnPr = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/review/present/own.js', () => ({ presentOwnPr: (...args: unknown[]) => presentOwnPr(...args) }));

const { publishStaged, publishWork, refusal } = await import('./publish.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd })).stdout.trim();
const ISSUE = { number: 9, url: 'https://github.com/northwind/shoppingcart/issues/9' } as TrackingIssue;

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'ronin-publish-'));
  const origin = join(root, 'origin.git');
  repoPath = join(root, 'repo');
  await run('git', ['init', '-q', '--bare', origin]);
  await run('git', ['clone', '-q', origin, repoPath]);
  await git(repoPath, 'config', 'user.name', 'ronin');
  await git(repoPath, 'config', 'user.email', 'ronin@example.com');
  await writeFile(join(repoPath, 'a.txt'), 'base\n');
  await git(repoPath, 'add', '.');
  await git(repoPath, 'commit', '-qm', 'base');
  await git(repoPath, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  await writeFile(join(repoPath, 'b.txt'), 'parte\n');
  await git(repoPath, 'add', '.');
  await git(repoPath, 'commit', '-qm', 'parte');
  const sha = await git(repoPath, 'rev-parse', 'HEAD');
  await git(repoPath, 'update-ref', 'refs/ronin/staged/ronin/9/slice-1', sha);
  await git(repoPath, 'reset', '-q', '--hard', 'HEAD~1');
  const staged: StagedChange = {
    taskId: '41',
    position: 1,
    branch: 'ronin/9/slice-1',
    base: 'main',
    sha,
    lease: null,
    title: 'Parte 1',
    body: 'Cuerpo',
    closes: true,
    review: null,
    presentation: null,
    prNumber: null,
  };

  return { origin, sha, staged };
}

beforeEach(() => {
  vi.clearAllMocks();
  model.staged = [];
  model.after = null;
});

describe('publishing what a run staged (#1220)', () => {
  it('pushes the branch, opens its pull request as the run would have, and forgets it', async () => {
    // Arrange
    const { origin, sha, staged } = await setup();

    // Act
    const done = await publishStaged(ISSUE, staged);

    // Assert
    expect(done).toBe(true);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(sha);
    expect(openChange).toHaveBeenCalledWith(9, 0, { branch: 'ronin/9/slice-1', base: 'main', title: 'Parte 1', body: 'Cuerpo', draft: false, closes: true });
    expect(dropStaged).toHaveBeenCalledWith({}, '41');
    expect(await git(repoPath, 'for-each-ref', 'refs/ronin/staged')).toBe('');
  });

  it('pushes reviewed commits to the pull request they are for, opening nothing, and closes what they fixed (#1256)', async () => {
    // Arrange
    const { origin, sha, staged } = await setup();
    const base = await git(repoPath, 'rev-parse', 'HEAD');
    await git(repoPath, 'push', '-q', 'origin', `${base}:refs/heads/ronin/9/slice-1`);
    const review = { sha, failed: false, note: 'Sin hallazgos para atender', resolved: ['k1'] };
    const answer = { action: { name: 'pr.comment' as const, input: { body: 'Hecho.' } }, prNumber: 52, triggers: [] };
    const onPr = { ...staged, title: null, body: null, lease: base, prNumber: 52, review, held: [answer] };

    // Act
    const done = await publishStaged(ISSUE, onPr);

    // Assert
    expect(done).toBe(true);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(sha);
    expect(openChange).not.toHaveBeenCalled();
    expect(recordStagedReview).toHaveBeenCalledWith(52, review);
    expect(keepStagedFindings).toHaveBeenCalledWith(52, onPr);
    expect(followUp).toHaveBeenCalledWith({}, expect.objectContaining({ pr: 52, headSha: sha, said: { fixed: ['k1'], still: [] } }));
    expect(presentOwnPr).toHaveBeenCalledWith(52, sha);
    expect(replayHeld).toHaveBeenCalledWith([answer]);
    expect(dropStaged).toHaveBeenCalledWith({}, '41');
  });

  it('only pushes the branch of a run that asked for no pull request, and goes on from a push already made', async () => {
    // Arrange
    const { origin, sha, staged } = await setup();
    await git(repoPath, 'push', '-q', 'origin', `${sha}:refs/heads/ronin/9/slice-1`);

    // Act
    const done = await publishStaged(ISSUE, { ...staged, title: null, body: null });

    // Assert
    expect(done).toBe(true);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(sha);
    expect(openChange).not.toHaveBeenCalled();
  });

  it('blocks the work, saying why, when someone pushed to the branch meanwhile, and keeps what was staged', async () => {
    // Arrange
    const { origin, staged } = await setup();
    await git(repoPath, 'push', '-q', 'origin', 'HEAD:refs/heads/ronin/9/slice-1');
    const theirs = await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1');

    // Act
    const done = await publishStaged(ISSUE, staged);

    // Assert
    expect(done).toBe(false);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(theirs);
    expect(notifyBlocker).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'needs_info', waitingFor: 'task', excerpt: expect.stringContaining('alguien subió') }),
    );
    expect(setState).toHaveBeenCalledWith(9, 'blocked');
    expect(dropStaged).not.toHaveBeenCalled();
    expect(openChange).not.toHaveBeenCalled();
  });

  it('reviews and presents it before publishing, and records both on its pull request once open', async () => {
    // Arrange
    const { origin, staged } = await setup();
    // The fix, an amend of the staged commit.
    const fixed = await git(repoPath, 'commit-tree', `${staged.sha}^{tree}`, '-p', `${staged.sha}^`, '-m', 'parte, arreglada');
    const review = { sha: fixed, failed: false, note: '1 hallazgo atendido' };
    model.staged = [staged];
    model.after = { ...staged, sha: fixed, body: 'Cuerpo\n\n## Preguntas', review };
    const data = { summary: ['Suma el IVA'], files: [], findings: [], dropped: [] };
    presentStaged.mockImplementationOnce(async () => void (model.after = { ...(model.after as object), presentation: { data } }));

    // Act
    const done = await publishWork(ISSUE);

    // Assert
    expect(done).toBe(true);
    expect(reviewStaged).toHaveBeenCalledWith({ number: 9, key: 'northwind/shoppingcart#9' }, staged);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(fixed);
    expect(openChange).toHaveBeenCalledWith(9, 0, expect.objectContaining({ body: 'Cuerpo\n\n## Preguntas' }));
    expect(recordStagedReview).toHaveBeenCalledWith(52, review);
    expect(presentStaged).toHaveBeenCalledWith({ number: 9, key: 'northwind/shoppingcart#9' }, expect.objectContaining({ sha: fixed }));
    expect(keepStagedPresentation).toHaveBeenCalledWith(52, expect.objectContaining({ sha: fixed }), data);
    expect(presentOwnPr).not.toHaveBeenCalled();
  });

  it('opens one whose presentation could not be made, keeps what its review left, and asks for it then, as before', async () => {
    // Arrange
    const { staged } = await setup();
    const review = { sha: staged.sha, failed: false, note: 'Sin hallazgos para atender', findings: [{ path: 'a.ts', from: 1, to: 1, kind: 'decision' }] };

    // Act
    const done = await publishStaged(ISSUE, { ...staged, review, presentation: { error: 'el agente no respondió' } });

    // Assert
    expect(done).toBe(true);
    expect(keepStagedPresentation).not.toHaveBeenCalled();
    expect(keepStagedFindings).toHaveBeenCalledWith(52, expect.objectContaining({ review }));
    expect(presentOwnPr).toHaveBeenCalledWith(52, staged.sha);
  });

  it('leaves it staged, unpublished, while there is no quota to review it', async () => {
    // Arrange
    const { origin, staged } = await setup();
    model.staged = [staged];
    reviewStaged.mockRejectedValueOnce(new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true }));

    // Act
    const done = await publishWork(ISSUE);

    // Assert
    expect(done).toBe(true);
    expect(await git(origin, 'branch', '--list', 'ronin/9/slice-1')).toBe('');
    expect(openChange).not.toHaveBeenCalled();
    expect(dropStaged).not.toHaveBeenCalled();
  });

  it("says what the repository refused, in a person's words", () => {
    // Act
    const reason = refusal(' ! [remote rejected] ronin/9/slice-1 -> ronin/9/slice-1 (protected branch hook declined)\n');

    // Assert
    expect(reason).toBe('el repositorio la rechazó (protected branch hook declined)');
  });
});
