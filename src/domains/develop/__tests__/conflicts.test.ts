import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = { productRepo: 'acme/product', productRepoPath: '', worktreeBasePath: '' };
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin' } }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));

// The agent's user, when a test plays the image: this same user, so git can
// run "as" it without root.
const agent: { user: null | { name: string; uid: number; gid: number; home: string } } = { user: null };
const leaseAgentUser = vi.fn(async (purpose: string, opts: { checkout?: string } = {}) => ({ ...agent.user!, id: 'l1', slot: 1, purpose, ...opts }));
const releaseCheckout = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/agents/agent-user.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/agent-user.js')>()),
  agentUsersOn: () => agent.user !== null,
  leaseAgentUser: (purpose: string, opts?: { checkout?: string }) => leaseAgentUser(purpose, opts),
  releaseAgentUser: async () => {},
  releaseCheckout: (...args: unknown[]) => releaseCheckout(...args),
}));

const { resolveConflicts, parseAgentResolution, renderConflictsOutcome } = await import('../conflicts.js');

let root: string;
let origin: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function commit(cwd: string, file: string, content: string, message: string): void {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', message);
}

// origin with "main" and "feature" branched from it; `onMain` and
// `onFeature` are what each side then writes to app.txt.
function setup(onMain: string | null, onFeature: string): void {
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(root, 'seed');
  git(root, 'clone', '-q', origin, seed);
  for (const dir of [seed]) {
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
  }
  commit(seed, 'app.txt', 'uno\ndos\ntres\n', 'base');
  git(seed, 'push', '-q', 'origin', 'HEAD:main');
  git(seed, 'checkout', '-q', '-b', 'feature');
  commit(seed, 'app.txt', onFeature, 'feature');
  git(seed, 'push', '-q', 'origin', 'feature');
  if (onMain !== null) {
    git(seed, 'checkout', '-q', 'main');
    commit(seed, 'app.txt', onMain, 'main');
    git(seed, 'push', '-q', 'origin', 'main');
  }
  repo.productRepoPath = join(root, 'product');
  git(root, 'clone', '-q', origin, repo.productRepoPath);
  git(repo.productRepoPath, 'config', 'user.name', 'Ronin');
  git(repo.productRepoPath, 'config', 'user.email', 'ronin@example.com');
}

// What the agent does at the end: the rebase carried on, with no editor.
function continueRebase(cwd: string): void {
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.editor=true', 'rebase', '--continue'], { cwd, stdio: 'ignore' });
}

// The feature branch on origin is main plus its own commits, one after the
// other: no merge in its history.
function expectRebased(): void {
  expect(git(origin, 'rev-parse', 'feature~1')).toBe(git(origin, 'rev-parse', 'main'));
  expect(git(origin, 'rev-list', '--merges', 'main..feature')).toBe('');
}

const pr = { state: 'OPEN' as const, headRefOid: '', headRefName: 'feature', baseRefName: 'main', isCrossRepository: false, title: 'Feature', body: '' };

function originFile(branch: string): string {
  return git(origin, 'show', `${branch}:app.txt`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-conflicts-'));
  origin = join(root, 'origin.git');
  repo.worktreeBasePath = join(root, 'worktrees');
  runAgentTask.mockReset();
  leaseAgentUser.mockClear();
  releaseCheckout.mockClear();
  agent.user = null;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveConflicts', () => {
  it('says so and pushes nothing when the PR already has the base', async () => {
    setup(null, 'uno\nDOS\ntres\n');
    const before = git(origin, 'rev-parse', 'feature');

    expect(await resolveConflicts(1, pr)).toEqual({ kind: 'up-to-date', base: 'main' });
    expect(git(origin, 'rev-parse', 'feature')).toBe(before);
  });

  it('rebases and pushes without the agent when git resolves it alone', async () => {
    setup('UNO\ndos\ntres\n', 'uno\ndos\nTRES\n');

    const outcome = await resolveConflicts(1, pr);

    expect(outcome.kind).toBe('rebased-clean');
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(originFile('feature')).toBe('UNO\ndos\nTRES');
    expectRebased();
    expect(git(origin, 'log', '-1', '--format=%s', 'feature')).toBe('feature');
  });

  it('has the agent resolve the conflicts and carry the rebase on, then pushes the branch', async () => {
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    runAgentTask.mockImplementation(async (task: { checkoutDir: string; outputPath: string; conflictedFiles: string[] }) => {
      expect(task.conflictedFiles).toEqual(['app.txt']);
      writeFileSync(join(task.checkoutDir, 'app.txt'), 'uno\ndos (main + feature)\ntres\n');
      git(task.checkoutDir, 'add', 'app.txt');
      continueRebase(task.checkoutDir);
      writeFileSync(
        task.outputPath,
        JSON.stringify({ resuelto: true, archivos: ['`app.txt`: junté los dos cambios'], revisar: [], verificacion: 'tests en verde' }),
      );
    });

    const outcome = await resolveConflicts(1, pr);
    expect(outcome).toMatchObject({ kind: 'resolved', files: ['app.txt'], resolution: { archivos: ['`app.txt`: junté los dos cambios'] } });
    expect(originFile('feature')).toBe('uno\ndos (main + feature)\ntres');
    expectRebased();
    expect(git(origin, 'log', '-1', '--format=%s', 'feature')).toBe('feature');
  });

  it('pushes nothing when the agent leaves the rebase half done', async () => {
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    const before = git(origin, 'rev-parse', 'feature');
    runAgentTask.mockImplementation(async (task: { checkoutDir: string; outputPath: string }) => {
      writeFileSync(join(task.checkoutDir, 'app.txt'), 'uno\ndos (main + feature)\ntres\n');
      git(task.checkoutDir, 'add', 'app.txt');
      writeFileSync(task.outputPath, JSON.stringify({ resuelto: true, archivos: [], revisar: [], verificacion: '' }));
    });

    const outcome = await resolveConflicts(1, pr);

    expect(outcome).toMatchObject({ kind: 'unresolved', reason: 'el rebase quedó a medias' });
    expect(git(origin, 'rev-parse', 'feature')).toBe(before);
  });

  it("rebases even when the product repo's commit hooks would fail", async () => {
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    const hooks = join(root, 'hooks');
    mkdirSync(hooks);
    for (const hook of ['pre-rebase', 'pre-commit', 'commit-msg']) {
      writeFileSync(join(hooks, hook), '#!/bin/sh\necho "dotnet: not found" >&2\nexit 1\n');
      chmodSync(join(hooks, hook), 0o755);
    }
    git(repo.productRepoPath, 'config', 'core.hooksPath', hooks);
    runAgentTask.mockImplementation(async (task: { checkoutDir: string; outputPath: string }) => {
      writeFileSync(join(task.checkoutDir, 'app.txt'), 'uno\ndos (main + feature)\ntres\n');
      git(task.checkoutDir, 'add', 'app.txt');
      continueRebase(task.checkoutDir);
      writeFileSync(task.outputPath, JSON.stringify({ resuelto: true, archivos: [], revisar: [], verificacion: '' }));
    });

    expect(await resolveConflicts(1, pr)).toMatchObject({ kind: 'resolved' });
    expect(originFile('feature')).toBe('uno\ndos (main + feature)\ntres');
  });

  it('pushes nothing when the agent says it resolved them but left conflict markers', async () => {
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    const before = git(origin, 'rev-parse', 'feature');
    runAgentTask.mockImplementation(async (task: { checkoutDir: string; outputPath: string }) => {
      git(task.checkoutDir, 'add', 'app.txt');
      continueRebase(task.checkoutDir);
      writeFileSync(task.outputPath, JSON.stringify({ resuelto: true, archivos: [], revisar: [], verificacion: '' }));
    });

    const outcome = await resolveConflicts(1, pr);
    expect(outcome).toMatchObject({ kind: 'unresolved', reason: 'quedaron marcas de conflicto en app.txt' });
    expect(git(origin, 'rev-parse', 'feature')).toBe(before);
  });

  it('pushes nothing when the agent leaves a decision to the team', async () => {
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    const before = git(origin, 'rev-parse', 'feature');
    runAgentTask.mockImplementation(async (task: { outputPath: string }) => {
      writeFileSync(
        task.outputPath,
        JSON.stringify({
          resuelto: false,
          archivos: [],
          revisar: ['los dos lados cambian el mismo cálculo'],
          verificacion: '',
          error: 'necesita una decisión del equipo',
        }),
      );
    });

    const outcome = await resolveConflicts(1, pr);
    expect(outcome).toMatchObject({ kind: 'unresolved', reason: 'necesita una decisión del equipo' });
    expect(git(origin, 'rev-parse', 'feature')).toBe(before);
  });

  it('never overwrites commits pushed to the branch while it was resolving', async () => {
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    runAgentTask.mockImplementation(async (task: { checkoutDir: string; outputPath: string }) => {
      const other = join(root, 'other');
      git(root, 'clone', '-q', '-b', 'feature', origin, other);
      git(other, 'config', 'user.name', 'Ana');
      git(other, 'config', 'user.email', 'ana@example.com');
      commit(other, 'otro.txt', 'nuevo\n', 'otro cambio');
      git(other, 'push', '-q', 'origin', 'feature');
      writeFileSync(join(task.checkoutDir, 'app.txt'), 'uno\ndos\ntres\n');
      git(task.checkoutDir, 'add', 'app.txt');
      continueRebase(task.checkoutDir);
      writeFileSync(task.outputPath, JSON.stringify({ resuelto: true, archivos: [], revisar: [], verificacion: '' }));
    });
    const outcome = await resolveConflicts(1, pr);
    expect(outcome).toEqual({ kind: 'branch-moved', base: 'main' });
    expect(git(origin, 'log', '-1', '--format=%s', 'feature')).toBe('otro cambio');
  });

  it('leaves no checkout behind', async () => {
    setup('UNO\ndos\ntres\n', 'uno\ndos\nTRES\n');
    await resolveConflicts(1, pr);
    expect(git(repo.productRepoPath, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(() => readFileSync(join(repo.worktreeBasePath, 'conflicts-pr-1', 'app.txt'))).toThrow();
  });
});

// A work delegated on another change's branch (#1040): "dep" off main with
// two commits, "feature" off dep, and dep squash-merged into main. Returns
// where feature left dep, what the rebase cuts at.
function setupLanded(): string {
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(root, 'seed');
  git(root, 'clone', '-q', origin, seed);
  git(seed, 'config', 'user.name', 'Test');
  git(seed, 'config', 'user.email', 'test@example.com');
  commit(seed, 'app.txt', 'uno\ndos\ntres\n', 'base');
  git(seed, 'push', '-q', 'origin', 'HEAD:main');
  git(seed, 'checkout', '-q', '-b', 'dep');
  commit(seed, 'app.txt', 'UNO\ndos\ntres\n', 'dep 1');
  commit(seed, 'app.txt', 'Uno\ndos\ntres\n', 'dep 2');
  git(seed, 'push', '-q', 'origin', 'dep');
  const fork = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'checkout', '-q', '-b', 'feature');
  commit(seed, 'app.txt', 'Uno\ndos\nTRES\n', 'feature');
  git(seed, 'push', '-q', 'origin', 'feature');
  git(seed, 'checkout', '-q', 'main');
  git(seed, 'merge', '-q', '--squash', 'dep');
  git(seed, 'commit', '-q', '-m', 'dep (squash)');
  git(seed, 'push', '-q', 'origin', 'main');
  repo.productRepoPath = join(root, 'product');
  git(root, 'clone', '-q', origin, repo.productRepoPath);
  git(repo.productRepoPath, 'config', 'user.name', 'Ronin');
  git(repo.productRepoPath, 'config', 'user.email', 'ronin@example.com');

  return fork;
}

describe('resolveConflicts — after the base it was delegated on landed (#1040)', () => {
  it('cuts at where the branch left that base: only its own commits go on main, with no conflicts', async () => {
    const fork = setupLanded();

    const outcome = await resolveConflicts(1, pr, { upstream: fork });

    expect(outcome.kind).toBe('rebased-clean');
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(originFile('feature')).toBe('Uno\ndos\nTRES');
    expectRebased();
  });
});

describe("resolveConflicts — in the agent's clone (#257)", () => {
  it('rebases, lets the agent resolve and carry it on, and pushes, with nothing of it in the shared repo', async () => {
    agent.user = { name: 'agent-test', uid: process.getuid!(), gid: process.getgid!(), home: process.env.HOME ?? tmpdir() };
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    runAgentTask.mockImplementation(async (task: { checkoutDir: string; outputPath: string }) => {
      // Its own clone, not a worktree of the shared repo.
      expect(git(task.checkoutDir, 'rev-parse', '--git-dir')).toBe('.git');
      writeFileSync(join(task.checkoutDir, 'app.txt'), 'uno\ndos (main + feature)\ntres\n');
      git(task.checkoutDir, 'add', 'app.txt');
      continueRebase(task.checkoutDir);
      writeFileSync(task.outputPath, JSON.stringify({ resuelto: true, archivos: [], revisar: [], verificacion: '' }));
    });

    const outcome = await resolveConflicts(1, pr);
    expect(outcome.kind).toBe('resolved');
    expect(originFile('feature')).toBe('uno\ndos (main + feature)\ntres');
    expectRebased();
    expect(git(repo.productRepoPath, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(() => readFileSync(join(repo.worktreeBasePath, 'conflicts-pr-1', 'app.txt'))).toThrow();
    // A user of its own for the checkout, gone with it.
    const dir = join(repo.worktreeBasePath, 'conflicts-pr-1');
    expect(leaseAgentUser).toHaveBeenCalledWith('conflictos pull request #1', { checkout: dir });
    expect(releaseCheckout).toHaveBeenCalledWith(dir);
  });

  it("lets the checkout's user go when the agent fails too", async () => {
    agent.user = { name: 'agent-test', uid: process.getuid!(), gid: process.getgid!(), home: process.env.HOME ?? tmpdir() };
    setup('uno\ndos (main)\ntres\n', 'uno\ndos (feature)\ntres\n');
    runAgentTask.mockRejectedValue(new Error('se cortó'));

    await expect(resolveConflicts(1, pr)).rejects.toThrow('se cortó');

    expect(releaseCheckout).toHaveBeenCalledWith(join(repo.worktreeBasePath, 'conflicts-pr-1'));
    expect(() => readFileSync(join(repo.worktreeBasePath, 'conflicts-pr-1', 'app.txt'))).toThrow();
  });
});

describe('parseAgentResolution', () => {
  it('is only resolved when the agent says so and gives no error', () => {
    expect(parseAgentResolution('{"resuelto": true, "archivos": ["a"], "revisar": [" b ", ""], "verificacion": " ok "}')).toEqual({
      resuelto: true,
      archivos: ['a'],
      revisar: ['b'],
      verificacion: 'ok',
    });
    expect(parseAgentResolution('{"resuelto": true, "error": "no pude"}')).toMatchObject({ resuelto: false, error: 'no pude' });
    expect(parseAgentResolution('{"resuelto": "sí"}').resuelto).toBe(false);
  });
});

describe('renderConflictsOutcome', () => {
  it('tells how each file was resolved and what to review', () => {
    const text = renderConflictsOutcome({
      kind: 'resolved',
      base: 'main',
      sha: 'abcdef1234',
      files: ['a.ts'],
      resolution: { resuelto: true, archivos: ['`a.ts`: junté los dos'], revisar: ['mirá el redondeo'], verificacion: 'typecheck y tests en verde' },
    });
    expect(text.split('\n')[0]).toBe('✅ Rebasé el pull request sobre `main`, resolví los conflictos y subí la rama (abcdef1). Typecheck y tests en verde.');
    expect(text).toContain('**Para revisar antes de mergear**\n- mirá el redondeo');
    expect(text).toContain('<details><summary>Cómo quedó cada archivo (1)</summary>\n\n- `a.ts`: junté los dos');
  });

  // #678: the result and what to look at in a few lines; each file, folded.
  it('stays short with a typical resolution: what is seen before the files is a few lines', () => {
    const text = renderConflictsOutcome({
      kind: 'resolved',
      base: 'main',
      sha: 'abcdef1234',
      files: ['a.ts', 'b.test.ts', 'c.ts'],
      resolution: {
        resuelto: true,
        archivos: [
          '`a.ts`: conservé la validación del PR después del chequeo de cambios de main',
          '`b.test.ts`: los dos bloques de tests',
          '`c.ts`: el import renombrado de main',
        ],
        revisar: ['Una entrada sin cambios ya no muestra el error de campo obligatorio.'],
        verificacion: 'tests, tipos y lint pasan',
      },
    });

    const visible = text.slice(0, text.indexOf('<details>'));
    expect(visible.length).toBeLessThan(300);
    expect(visible.trim().split('\n')).toHaveLength(4);
  });

  it('asks to run it again when the branch moved', () => {
    expect(renderConflictsOutcome({ kind: 'branch-moved', base: 'main' })).toContain('Vuelve a pedirlo desde el tablero.');
  });
});
