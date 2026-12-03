import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));

// The lock is locks.ts's, shared by every process of the runner; here, one
// turn at a time inside the test, to see publishEvidence take it.
const lock = vi.hoisted(() => {
  let last: Promise<unknown> = Promise.resolve();
  const taken: string[] = [];
  return {
    taken,
    withResourceLock: (resource: string, _mode: string, fn: () => Promise<void>) => {
      taken.push(resource);
      const run = last.then(fn);
      last = run.catch(() => undefined);
      return run.then(() => true);
    },
  };
});
vi.mock('@platform/locks/locks.js', () => ({ withResourceLock: lock.withResourceLock }));

import { EVIDENCE_BRANCH, evidenceUrl, publishEvidence } from '../evidence-store.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let base: string;
let remote: string;
let clone: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'ronin-evidence-test-'));
  remote = join(base, 'remote.git');
  clone = join(base, 'clone');
  git(base, 'init', '-q', '--bare', remote);
  git(base, 'clone', '-q', remote, clone);
  git(clone, 'config', 'user.email', 'r@x');
  git(clone, 'config', 'user.name', 'r');
  await writeFile(join(clone, 'app.txt'), 'app');
  git(clone, 'add', '.');
  git(clone, 'commit', '-qm', 'app');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe('publishEvidence', () => {
  it('creates the orphan branch, then adds on top, without touching the checkout', async () => {
    await writeFile(join(base, 'a.png'), 'A');
    const first = await publishEvidence(clone, [{ src: join(base, 'a.png'), path: 'backoffice/run-1/F-0001/antes-1.png' }], 'run 1');
    expect(git(remote, 'rev-parse', EVIDENCE_BRANCH)).toBe(first);
    expect(git(remote, 'rev-list', '--count', EVIDENCE_BRANCH)).toBe('1');
    expect(git(remote, 'show', `${first}:backoffice/run-1/F-0001/antes-1.png`)).toBe('A');

    await writeFile(join(base, 'b.png'), 'B');
    const second = await publishEvidence(clone, [{ src: join(base, 'b.png'), path: 'backoffice/run-2/F-0002/despues.png' }], 'run 2');
    expect(git(remote, 'rev-parse', `${second}^`)).toBe(first);
    expect(git(remote, 'ls-tree', '-r', '--name-only', second).split('\n')).toEqual([
      'backoffice/run-1/F-0001/antes-1.png',
      'backoffice/run-2/F-0002/despues.png',
    ]);
    // Unrelated to main, and the checkout is as it was.
    expect(() => git(remote, 'merge-base', 'main', second)).toThrow();
    expect(git(clone, 'status', '--porcelain')).toBe('');
  });

  it('publishes every one of many workers at once, each on top of the others, one turn at a time', async () => {
    const workers = Array.from({ length: 10 }, (_, i) => i);
    const clones = workers.map((i) => join(base, `worker-${i}`));
    for (const [i, dir] of clones.entries()) {
      git(base, 'clone', '-q', remote, dir);
      git(dir, 'config', 'user.email', 'r@x');
      git(dir, 'config', 'user.name', 'r');
      await writeFile(join(base, `${i}.png`), String(i));
    }
    lock.taken.length = 0;

    const shas = await Promise.all(
      clones.map((dir, i) => publishEvidence(dir, [{ src: join(base, `${i}.png`), path: `pedido-${i}/antes.png` }], `pedido ${i}`)),
    );

    expect(lock.taken).toEqual(workers.map(() => 'evidence-branch'));
    expect(new Set(shas).size).toBe(workers.length);
    expect(git(remote, 'rev-list', '--count', EVIDENCE_BRANCH)).toBe(String(workers.length));
    expect(git(remote, 'ls-tree', '-r', '--name-only', EVIDENCE_BRANCH).split('\n').sort()).toEqual(workers.map((i) => `pedido-${i}/antes.png`).sort());
  });
});

describe('evidenceUrl', () => {
  it('points at the commit, so the link never moves', () => {
    expect(evidenceUrl('abc123', 'backoffice/2026-10-12-7/F-0003/antes 1.png')).toBe(
      'https://github.com/northwind/shoppingcart/blob/abc123/backoffice/2026-10-12-7/F-0003/antes%201.png?raw=true',
    );
  });
});
