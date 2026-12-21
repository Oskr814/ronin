import { execFile } from 'node:child_process';
import { mkdtemp, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StagedChange } from '@domains/model/staged.js';

// A staged change's presentation (#1220): made before its PR exists, from
// the diff in ronin's repo, and saved under the PR once it's open.

let repoPath = '';
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: repoPath, worktreeBasePath: join(repoPath, '..', 'worktrees') }),
}));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent' } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
const marked = vi.fn();
vi.mock('@domains/model/staged.js', () => ({ markStagedPresentation: (...args: unknown[]) => marked(...args) }));
const store = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../store.js', () => ({
  requestPresentation: async (...args: unknown[]) => void store.calls.push(['request', args[1]]),
  finishPresentation: async (...args: unknown[]) => void store.calls.push(['finish', args[1], args[2]]),
}));
vi.mock('@domains/review/findings/store.js', () => ({
  saveFindings: async (...args: unknown[]) => {
    store.calls.push(['findings', args[1]]);
    return { added: 1, updated: 0, kept: 0, skipped: 0, ids: ['f1'] };
  },
}));

const { keepStagedPresentation, presentStaged } = await import('../staged.js');
const { localChangedFiles } = await import('../local-files.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd })).stdout.trim();
const ISSUE = { number: 9, key: 'northwind/shoppingcart#9' };

// GitHub with main, and ronin's repo with a part staged on it: a changed
// file, a new one and a renamed one.
async function setup(): Promise<StagedChange> {
  const root = await mkdtemp(join(tmpdir(), 'ronin-staged-present-'));
  const origin = join(root, 'origin.git');
  repoPath = join(root, 'repo');
  await run('git', ['init', '-q', '--bare', origin]);
  await run('git', ['clone', '-q', origin, repoPath]);
  await git(repoPath, 'config', 'user.name', 'ronin');
  await git(repoPath, 'config', 'user.email', 'ronin@example.com');
  await writeFile(join(repoPath, 'total.ts'), 'export const total = (a: number) => a;\n');
  await writeFile(join(repoPath, 'viejo.ts'), Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n');
  await git(repoPath, 'add', '.');
  await git(repoPath, 'commit', '-qm', 'base');
  await git(repoPath, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  await writeFile(join(repoPath, 'total.ts'), 'export const total = (a: number) => a * 1.15;\n');
  await writeFile(join(repoPath, 'iva.ts'), 'export const IVA = 0.15;\n');
  await rename(join(repoPath, 'viejo.ts'), join(repoPath, 'nuevo.ts'));
  await git(repoPath, 'add', '-A');
  await git(repoPath, 'commit', '-qm', 'parte');
  const sha = await git(repoPath, 'rev-parse', 'HEAD');

  return {
    taskId: '41',
    position: 1,
    branch: 'ronin/9/slice-1',
    base: 'main',
    sha,
    lease: null,
    title: 'Parte 1',
    body: '',
    closes: false,
    review: null,
    presentation: null,
    prNumber: null,
  };
}

const REPLY = JSON.stringify({
  summary: ['Suma el IVA al total.'],
  files: [{ path: 'total.ts', category: 'logic', summary: 'Multiplica por el IVA.' }],
  findings: [],
});

beforeEach(() => {
  vi.clearAllMocks();
  store.calls = [];
});

describe('the presentation of a staged change (#1220)', () => {
  it('reads its files from ronin’s repo, as GitHub would give them', async () => {
    // Arrange
    const staged = await setup();

    // Act
    const files = await localChangedFiles(await git(repoPath, 'rev-parse', 'origin/main'), staged.sha);

    // Assert
    expect(files.map(({ patch: _, ...f }) => f)).toEqual([
      { path: 'iva.ts', status: 'added', additions: 1, deletions: 0 },
      { path: 'nuevo.ts', previousPath: 'viejo.ts', status: 'renamed', additions: 0, deletions: 0 },
      { path: 'total.ts', status: 'modified', additions: 1, deletions: 1 },
    ]);
    expect(files[2]!.patch).toBe('@@ -1 +1 @@\n-export const total = (a: number) => a;\n+export const total = (a: number) => a * 1.15;');
  });

  it('is made in the branch’s workshop, reading only, on a copy of its session, and kept with the change', async () => {
    // Arrange
    const staged = await setup();
    runAgentTask.mockResolvedValue(REPLY);

    // Act
    await presentStaged(ISSUE, staged);

    // Assert
    const prepared = await runAgentTask.mock.calls[0][0].prepare();
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ type: 'pr-question', issueNumber: 9, sliceIndex: 0 });
    expect(prepared).toMatchObject({ branch: 'ronin/9/slice-1', checkout: { kind: 'pr-branch' }, forkSession: true, sealed: expect.any(Object) });
    expect(prepared.prompt).toContain('todavía no publicó');
    expect(prepared.prompt).toContain('total.ts (modified, +1 −1)');
    expect(marked).toHaveBeenCalledWith({}, '41', { data: expect.objectContaining({ summary: ['Suma el IVA al total.'] }) });
  });

  it('waits without quota, and keeps why it failed otherwise', async () => {
    // Arrange
    const staged = await setup();
    runAgentTask.mockRejectedValueOnce(new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true }));
    await expect(presentStaged(ISSUE, staged)).rejects.toBeInstanceOf(AgentQuotaError);
    runAgentTask.mockResolvedValueOnce('no sé');

    // Act
    await presentStaged(ISSUE, staged);

    // Assert
    expect(marked.mock.calls).toEqual([[{}, '41', { error: expect.stringContaining('JSON') }]]);
  });

  it('is saved under its PR once open, with its findings on their lines', async () => {
    // Arrange
    const staged = await setup();
    const data = { summary: ['Suma el IVA.'], files: [], findings: [{ kind: 'risk' }], questions: [], dropped: [] } as never;
    const key = { repo: 'northwind/shoppingcart', pr: 52, headSha: staged.sha };

    // Act
    await keepStagedPresentation(52, staged, data);

    // Assert
    expect(store.calls).toEqual([
      ['request', expect.objectContaining({ ...key, source: 'run', again: true })],
      ['findings', expect.objectContaining({ ...key, origin: 'run', findings: [{ kind: 'risk' }] })],
      ['finish', key, { data: expect.objectContaining({ summary: ['Suma el IVA.'], left: ['f1'] }), source: 'run' }],
    ]);
  });
});
