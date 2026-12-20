import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The locks are in the database (#831).
useTestDb(['locks', 'lock_waits']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// A run waiting for the workshop's changes looks again every 30 s: here, at once.
vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setTimeout: (_ms: number, value?: unknown) => new Promise((resolve) => setTimeout(() => resolve(value), 20)),
}));

const root = mkdtempSync(join(tmpdir(), 'ronin-workshop-'));
const entry = {
  productRepo: 'northwind/shoppingcart',
  productRepoPath: join(root, 'repo'),
  worktreeBasePath: join(root, 'worktrees'),
  worktreeBaseRef: 'origin/main',
};
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => entry,
  withActiveRepo: (_entry: unknown, fn: () => unknown) => fn(),
}));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [entry] }));
vi.mock('@platform/agents/repo-agent.js', async () => {
  const { ClaudeAgent } = await import('@platform/integrations/claude/agent.js');
  const account = () => ({ kind: 'claude', account: 'default', claudeConfigDir: join(root, 'account') });
  return { repoAccount: account, repoAgent: () => new ClaudeAgent({ connectionId: 'c', ...account() }) };
});

// A user per clone, as agent-user.ts leases them, without real uids.
const leases = new Map<string, { name: string }>();
const leaseAgentUser = vi.fn(async (_purpose: string, opts: { checkout?: string } = {}) => {
  const lease = { name: `agent-${leases.size + 1}`, uid: 0, gid: 0, home: root, id: String(leases.size + 1), slot: leases.size + 1, purpose: '' };
  if (opts.checkout) leases.set(opts.checkout, lease);
  return lease;
});
vi.mock('@platform/agents/agent-user.js', () => ({
  leaseAgentUser: (purpose: string, opts?: { checkout?: string }) => leaseAgentUser(purpose, opts),
  releaseAgentUser: async () => {},
  checkoutLease: async (dir: string) => leases.get(dir) ?? null,
  releaseCheckout: async (dir: string) => void leases.delete(dir),
  asAgent: (_user: unknown, opts: object) => opts,
}));
vi.mock('@platform/git/agent-clones.js', async (importOriginal) => ({
  resolveCloneRef: (await importOriginal<typeof import('@platform/git/agent-clones.js')>()).resolveCloneRef,
  agentCloneAt: async (dir: string, ref: string) => {
    mkdirSync(dir, { recursive: true });
    git(dir, 'clone', '--quiet', '--shared', '--no-checkout', entry.productRepoPath, '.');
    git(dir, 'fetch', '--quiet', '--no-tags', entry.productRepoPath, '+refs/remotes/origin/*:refs/remotes/origin/*');
    git(dir, 'checkout', '--quiet', '--detach', ref);
    return dir;
  },
}));

const { AgentQuotaError, AgentTimeoutError } = await import('./errors.js');
const {
  inWorkshop,
  keepReading,
  markWorkshopApp,
  markWorkshopChanges,
  openWorkshop,
  pruneWorkshops,
  removeBranchWorkshop,
  sweepWorkshops,
  workshopClone,
  workshopDirFor,
} = await import('./workshop.js');

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
const origin = join(root, 'origin');
const BRANCH = 'ronin/12/slice-1';
const HOUR = 60 * 60 * 1000;

function commitOnOrigin(branch: string, file: string, text: string) {
  git(origin, 'checkout', '--quiet', '-B', branch);
  writeFileSync(join(origin, file), text);
  git(origin, 'add', '-A');
  git(origin, 'commit', '--quiet', '-m', file);
  git(origin, 'checkout', '--quiet', 'main');
}

// What a run sees and leaves: the workshop's dir, its file, its session.
const run = (leave?: (dir: string) => void, session = 'sesion-1') =>
  inWorkshop(BRANCH, { kind: 'branch' }, 'implement-slice', async (w) => {
    const seen = { dir: w.dir, user: w.user.name, file: readFileSync(join(w.dir, 'a.txt'), 'utf8'), resume: w.conversation.resume };
    leave?.(w.dir);
    // The agent keeps its session under projects/<folder>/ in its config.
    mkdirSync(join(w.conversation.dir, 'projects', 'w'), { recursive: true });
    writeFileSync(join(w.conversation.dir, 'projects', 'w', `${session}.jsonl`), '{}');
    await w.conversation.onSession(session);
    return seen;
  });

beforeEach(() => {
  execFileSync('rm', ['-rf', origin, entry.productRepoPath, entry.worktreeBasePath]);
  leases.clear();
  leaseAgentUser.mockClear();
  mkdirSync(origin);
  git(origin, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(origin, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(origin, 'a.txt'), 'base');
  git(origin, 'add', '-A');
  git(origin, 'commit', '--quiet', '-m', 'base');
  execFileSync('git', ['clone', '--quiet', origin, entry.productRepoPath]);
});

describe("a branch's workshop", () => {
  it('starts a new branch from the base, with a user of its own, and no session to resume', async () => {
    const seen = await run();

    expect(seen).toEqual({ dir: workshopDirFor(BRANCH), user: 'agent-1', file: 'base', resume: null });
    expect(git(seen.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH);
  });

  it('keeps the clone and its user for the next run, which resumes the session and starts from origin, keeping what git ignores', async () => {
    await run((dir) => {
      mkdirSync(join(dir, 'node_modules'));
      writeFileSync(join(dir, 'node_modules', 'dep.js'), 'x');
      writeFileSync(join(dir, 'a.txt'), 'sin subir');
    });
    commitOnOrigin(BRANCH, 'a.txt', 'subido');

    const seen = await run(undefined, 'sesion-2');

    expect(seen).toMatchObject({ user: 'agent-1', file: 'subido', resume: 'sesion-1' });
    expect(existsSync(join(seen.dir, 'node_modules', 'dep.js'))).toBe(true);
    expect(leaseAgentUser).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(`${seen.dir}.agent/workshop.json`, 'utf8'))).toMatchObject({ branch: BRANCH, session: 'sesion-2' });
  });

  it("starts from what ronin staged on the branch and hasn't published, also to fix it, with the session of the run that wrote it (#1220)", async () => {
    // Arrange
    await run();
    const repo = entry.productRepoPath;
    git(repo, 'checkout', '--quiet', '-b', 'tmp');
    writeFileSync(join(repo, 'a.txt'), 'preparado');
    git(repo, 'commit', '--quiet', '-am', 'parte');
    git(repo, 'update-ref', `refs/ronin/staged/${BRANCH}`, 'HEAD');
    git(repo, 'checkout', '--quiet', 'main');
    const fixing = () =>
      inWorkshop(BRANCH, { kind: 'pr-branch' }, 'fix-findings', async (w) => ({
        file: readFileSync(join(w.dir, 'a.txt'), 'utf8'),
        resume: w.conversation.resume,
      }));

    // Act
    const fixed = await fixing();
    git(repo, 'update-ref', '-d', `refs/ronin/staged/${BRANCH}`);
    commitOnOrigin(BRANCH, 'a.txt', 'publicado');
    const published = await fixing();

    // Assert
    expect(fixed).toEqual({ file: 'preparado', resume: 'sesion-1' });
    expect(published.file).toBe('publicado');
  });

  it('starts a new session when the one before is gone', async () => {
    const { dir } = await run();
    execFileSync('rm', ['-rf', join(`${dir}.agent`, 'claude', 'projects')]);

    const seen = await run();

    expect(seen.resume).toBeNull();
  });

  // #950: a run the quota or its time cut leaves its work for the next.
  it('after a run that was cut, starts in the tree it left, with its session, and says so; after one that ended, from origin again', async () => {
    const cut = (error: Error) =>
      inWorkshop(BRANCH, { kind: 'branch' }, 'implement-slice', async (w) => {
        writeFileSync(join(w.dir, 'a.txt'), 'a medias');
        mkdirSync(join(w.conversation.dir, 'projects', 'w'), { recursive: true });
        writeFileSync(join(w.conversation.dir, 'projects', 'w', 'sesion-cortada.jsonl'), '{}');
        await w.conversation.onSession('sesion-cortada');
        throw error;
      });
    const seenBy = () =>
      inWorkshop(BRANCH, { kind: 'branch' }, 'implement-slice', async (w) => ({
        file: readFileSync(join(w.dir, 'a.txt'), 'utf8'),
        resume: w.conversation.resume,
        interrupted: w.conversation.interrupted,
      }));

    await expect(cut(new AgentQuotaError('sin cuota'))).rejects.toThrow('sin cuota');
    const afterQuota = await seenBy();
    await expect(cut(new AgentTimeoutError('pasó su tiempo'))).rejects.toThrow('pasó su tiempo');
    await expect(cut(new Error('falló'))).rejects.toThrow('falló');
    const afterFailure = await seenBy();

    expect(afterQuota).toEqual({ file: 'a medias', resume: 'sesion-cortada', interrupted: true });
    expect(afterFailure).toEqual({ file: 'base', resume: 'sesion-cortada', interrupted: undefined });
  });

  it('starts from origin after a run the quota did not let start', async () => {
    await run((dir) => writeFileSync(join(dir, 'a.txt'), 'sin subir'));
    await expect(
      inWorkshop(BRANCH, { kind: 'branch' }, 'implement-slice', async () => {
        throw new AgentQuotaError('sin cuota', { gated: true });
      }),
    ).rejects.toThrow('sin cuota');

    const seen = await run();

    expect(seen.file).toBe('base');
  });

  // #898, part 6: the commits of changes asked of the companion, not pushed yet.
  it('keeps its pending changes from whoever reads it, and makes a run wait until they go', async () => {
    // Arrange
    const { dir } = await run();
    commitOnOrigin(BRANCH, 'a.txt', 'subido');
    writeFileSync(join(dir, 'a.txt'), 'pedido');
    git(dir, 'commit', '--quiet', '-am', 'Cambio pedido');
    const local = git(dir, 'rev-parse', 'HEAD');
    await markWorkshopChanges(dir, { owner: 'ana-dev', base: 'abc' });
    const order: string[] = [];

    // Act
    const read = await workshopClone(BRANCH, 'preview #12');
    const readAt = git(dir, 'rev-parse', 'HEAD');
    const waiting = inWorkshop(BRANCH, { kind: 'branch' }, 'fix-comments', async () => void order.push('run'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    order.push('sent');
    await markWorkshopChanges(dir, null);
    await waiting;

    // Assert
    expect(read.fresh).toBe(false);
    expect(readAt).toBe(local);
    expect(order).toEqual(['sent', 'run']);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('subido');
  });

  it('runs one at a time: the second waits for the first', async () => {
    const order: string[] = [];
    let release!: () => void;
    const first = inWorkshop(BRANCH, { kind: 'branch' }, 'a', async () => {
      order.push('first');
      await new Promise<void>((resolve) => (release = resolve));
      order.push('first done');
    });
    await vi.waitFor(() => expect(order).toEqual(['first']));
    const second = inWorkshop(BRANCH, { kind: 'branch' }, 'b', async () => void order.push('second'));

    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['first', 'first done', 'second']);
  });

  it('is swept once its branch has no open PR and nobody used it for a while, with its session', async () => {
    const { dir } = await run();

    const open = await sweepWorkshops([{ headRefName: BRANCH }], Date.now() + 2 * HOUR);
    const recent = await sweepWorkshops([], Date.now());
    const closed = await sweepWorkshops([], Date.now() + 2 * HOUR);

    expect([open, recent, closed]).toEqual([[], [], [BRANCH]]);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.agent`)).toBe(false);
    expect(leases.has(dir)).toBe(false);
  });

  it("goes at once, with its session, when its branch's run ends and it never gets a PR (#996)", async () => {
    const { dir } = await run();

    const removed = await removeBranchWorkshop(BRANCH);
    const again = await removeBranchWorkshop(BRANCH);

    expect([removed, again]).toEqual([true, false]);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.agent`)).toBe(false);
    expect(leases.has(dir)).toBe(false);
  });

  it('waits a week, not an hour, to sweep the workshop of a run that was cut', async () => {
    const dir = workshopDirFor(BRANCH);
    await expect(
      inWorkshop(BRANCH, { kind: 'branch' }, 'implement-slice', async () => {
        throw new AgentQuotaError('sin cuota');
      }),
    ).rejects.toThrow();

    const hours = await sweepWorkshops([], Date.now() + 2 * HOUR);
    const week = await sweepWorkshops([], Date.now() + 8 * 24 * HOUR);

    expect([hours, week]).toEqual([[], [BRANCH]]);
    expect(existsSync(dir)).toBe(false);
  });

  it('past the disk limit, loses the clones least used, and keeps their sessions', async () => {
    const { dir } = await run();
    const other = 'feat/otro';
    commitOnOrigin(other, 'b.txt', 'otro');
    await inWorkshop(other, { kind: 'pr-branch' }, 'fix-comments', async () => {});
    const old = new Date(Date.now() - HOUR);
    writeFileSync(`${dir}.agent/workshop.json`, JSON.stringify({ branch: BRANCH, session: 'sesion-1', at: old.toISOString() }));

    const pruned = await pruneWorkshops(0.0000001);
    const none = await pruneWorkshops(100);

    expect(pruned[0]).toBe(dir);
    expect(none).toEqual([]);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.agent/workshop.json`)).toBe(true);
  });

  it('with an app running from it (a preview), is neither swept nor pruned, until it says it no longer has one', async () => {
    const { dir } = await run();
    await markWorkshopApp(dir, true);

    const swept = await sweepWorkshops([], Date.now() + 2 * HOUR);
    const pruned = await pruneWorkshops(0.0000001);
    await markWorkshopApp(dir, false);
    const after = await sweepWorkshops([], Date.now() + 2 * HOUR);

    expect([swept, pruned]).toEqual([[], []]);
    expect(after).toEqual([BRANCH]);
  });

  it('opens for reading on a copy of the branch session, and keeps that copy for the next one', async () => {
    await run();
    commitOnOrigin(BRANCH, 'a.txt', 'subido');

    const first = await openWorkshop(BRANCH, 'companion');
    mkdirSync(join(first.agentDir, 'projects', 'w'), { recursive: true });
    writeFileSync(join(first.agentDir, 'projects', 'w', 'copia-1.jsonl'), '{}');
    await keepReading(first, 'copia-1');
    const second = await openWorkshop(BRANCH, 'companion');

    expect(first).toMatchObject({ dir: workshopDirFor(BRANCH), user: { name: 'agent-1' }, resume: 'sesion-1', fork: true, from: 'sesion-1' });
    expect(second).toMatchObject({ resume: 'copia-1', fork: false, from: 'sesion-1' });
  });

  it('forks again once a run leaves a new session on the branch', async () => {
    await run();
    commitOnOrigin(BRANCH, 'a.txt', 'subido');
    const first = await openWorkshop(BRANCH, 'companion');
    mkdirSync(join(first.agentDir, 'projects', 'w'), { recursive: true });
    writeFileSync(join(first.agentDir, 'projects', 'w', 'copia-1.jsonl'), '{}');
    await keepReading(first, 'copia-1');
    await run(undefined, 'sesion-2');

    const next = await openWorkshop(BRANCH, 'companion');

    expect(next).toMatchObject({ resume: 'sesion-2', fork: true, from: 'sesion-2' });
  });

  it("on a PR without a session, reads from scratch, in a clone of the branch, and that becomes the branch's session", async () => {
    commitOnOrigin('feat/persona', 'a.txt', 'de la persona');
    execFileSync('git', ['fetch', '--quiet', 'origin'], { cwd: entry.productRepoPath });

    const reading = await openWorkshop('feat/persona', 'companion');
    await keepReading(reading, 'lectura-1');

    expect(reading).toMatchObject({ resume: null, fork: false, from: null });
    expect(readFileSync(join(reading.dir, 'a.txt'), 'utf8')).toBe('de la persona');
    expect(JSON.parse(readFileSync(`${reading.dir}.agent/workshop.json`, 'utf8'))).toMatchObject({ branch: 'feat/persona', session: 'lectura-1' });
  });
});
