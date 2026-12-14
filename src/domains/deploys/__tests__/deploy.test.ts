import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeHost } from './fake-host.js';

// The repo's code host: the fake integration (#970).
let host: FakeHost;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => host.repoCode() }));

// The portal's requests and the releases, as the model keeps them (#838).
const listRequests = vi.fn();
vi.mock('@domains/model/requests/read.js', () => ({ listRequestRecords: (...args: unknown[]) => listRequests(...args) }));
const recordRelease = vi.fn();
vi.mock('@domains/model/releases.js', () => ({ recordRelease: (...args: unknown[]) => recordRelease(...args) }));
const writeSoon = vi.fn();
vi.mock('../novedades/launch.js', () => ({ writeSoon: (...args: unknown[]) => writeSoon(...args) }));

import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { appsOf, pendingChanges, planRelease, prOf, publishRelease, recordFoundReleases, validTag } from '../deploy.js';
import { addDeploy, FOUND_BY, listDeploys } from '../store.js';
import { tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// The locks and the runs are in the database (#831).
useTestDb(['locks', 'lock_waits', 'runs', 'deploys']);

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd })).stdout.trim();

// An origin with a release (v1.0.0) and, after it, three squash-merged PRs:
// #1 and #2 change the same line of a.txt (#2 needs #1), #3 adds b.txt.
let base: string;
let origin: string;
let clone: string;
let entry: RepoEntry;
let publish: ReturnType<typeof vi.spyOn>;

async function commit(cwd: string, file: string, content: string, subject: string): Promise<void> {
  await mkdir(join(cwd, file, '..'), { recursive: true });
  await writeFile(join(cwd, file), content);
  await git(cwd, ['add', '.']);
  await git(cwd, ['commit', '-q', '-m', subject]);
}

beforeEach(async () => {
  vi.clearAllMocks();
  base = await mkdtemp(join(tmpdir(), 'ronin-deploy-test-'));
  origin = join(base, 'origin.git');
  const seed = join(base, 'seed');
  clone = join(base, 'repo');
  await execFileAsync('git', ['init', '-q', '--bare', origin]);
  await mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await git(seed, ['config', 'user.email', 'dev@example.com']);
  await git(seed, ['config', 'user.name', 'dev']);
  await commit(seed, 'ronin.app.json', JSON.stringify({ apps: { web: { path: 'apps/web' }, api: { path: 'apps/api/' } } }), 'initial');
  await commit(seed, 'apps/web/a.txt', 'uno\n', 'feat: a (#10)');
  await git(seed, ['tag', 'v1.0.0']);
  await commit(seed, 'apps/web/a.txt', 'dos\n', 'feat: a dice dos (#1)');
  await commit(seed, 'apps/web/a.txt', 'tres\n', 'feat: a dice tres (#2)');
  await commit(seed, 'apps/api/b.txt', 'b\n', 'fix: agrega b (#3)');
  await git(seed, ['remote', 'add', 'origin', origin]);
  await git(seed, ['push', '-q', 'origin', 'main', '--tags']);
  await execFileAsync('git', ['clone', '-q', origin, clone]);
  entry = { productRepo: 'acme/app', productRepoPath: clone, worktreeBaseRef: 'origin/main', deploy: { selective: true } };
  host = new FakeHost();
  await host.release('v1.0.0', '2026-10-01T00:00:00Z');
  publish = vi.spyOn(host.fake.releasePublishing!, 'publishRelease');
  listRequests.mockResolvedValue([
    { number: 7, repo: 'acme/app', pr: 3 },
    { number: 8, repo: 'otro/repo', pr: 3 },
  ]);
  recordRelease.mockResolvedValue(undefined);
});

afterEach(async () => {
  // A git process can still be writing under it (ENOTEMPTY once in the CI): retried.
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo(entry, fn);

describe('pendingChanges', () => {
  it('lists what the branch has after the last release, oldest first, with its PR, apps and requests', async () => {
    const pending = await inRepo(() => pendingChanges());
    expect(pending.base?.tag).toBe('v1.0.0');
    expect(pending.changes.map((c) => [c.pr, c.apps, c.pedidos])).toEqual([
      [1, ['web'], []],
      [2, ['web'], []],
      [3, ['api'], [7]],
    ]);
    expect(pending.changes[2].files).toEqual(['apps/api/b.txt']);
  });

  it('compares a pre-release with the last pre-release', async () => {
    expect((await inRepo(() => pendingChanges({ prerelease: true }))).base).toBeNull();
  });
});

describe('planRelease', () => {
  it('carries everything on the branch, on its head', async () => {
    const plan = await inRepo(() => planRelease({ tag: 'v1.1.0', prs: 'all' }));
    expect(plan.problems).toEqual([]);
    expect(plan.target).toBe(await git(clone, ['rev-parse', 'origin/main']));
    expect(plan.apps.sort()).toEqual(['api', 'web']);
    expect(plan.notes).toContain('- fix: agrega b (#3) · pedido P-7');
  });

  it('refuses a tag that exists or that git or a URL would choke on', async () => {
    expect((await inRepo(() => planRelease({ tag: 'v1.0.0', prs: 'all' }))).problems).toEqual([{ kind: 'tag-exists' }]);
    expect((await inRepo(() => planRelease({ tag: 'v1 .1', prs: 'all' }))).problems).toEqual([{ kind: 'tag-invalid' }]);
  });

  it('carries only the picked PR, cherry-picked onto the last release', async () => {
    const plan = await inRepo(() => planRelease({ tag: 'v1.0.1', prs: [3] }));
    expect(plan.problems).toEqual([]);
    expect(plan.changes.map((c) => c.pr)).toEqual([3]);
    expect(await git(clone, ['show', `${plan.target}:apps/api/b.txt`])).toBe('b');
    expect(await git(clone, ['show', `${plan.target}:apps/web/a.txt`])).toBe('uno');
    expect(await git(clone, ['rev-parse', `${plan.target}~1`])).toBe(await git(clone, ['rev-parse', 'v1.0.0']));
  });

  it('says which picked PR does not apply and which one it needs', async () => {
    const plan = await inRepo(() => planRelease({ tag: 'v1.0.1', prs: [2, 3] }));
    expect(plan.target).toBeNull();
    expect(plan.problems).toEqual([{ kind: 'conflict', pr: 2, sha: plan.changes[0].sha, files: ['apps/web/a.txt'], needs: [1] }]);
  });

  it('refuses picked PRs in a repo without deploy.selective, and a PR not pending', async () => {
    entry.deploy = {};
    expect((await inRepo(() => planRelease({ tag: 'v1.0.1', prs: [3] }))).problems).toContainEqual({ kind: 'not-selective' });
    entry.deploy = { selective: true };
    expect((await inRepo(() => planRelease({ tag: 'v1.0.1', prs: [10] }))).problems).toContainEqual({ kind: 'unknown-pr', pr: 10 });
  });

  it('refuses a pre-release in a repo that does not use them', async () => {
    await expect(inRepo(() => planRelease({ tag: 'rc1', prs: 'all', prerelease: true }))).rejects.toThrow(/no usa pre-releases/);
  });
});

describe('publishRelease', () => {
  it('pushes the tag, creates the release on it, records it, notes it in the model and starts its entry in Novedades', async () => {
    const record = await inRepo(() => publishRelease({ tag: 'v1.0.1', prs: [3], by: 'persona' }));
    const tagged = await git(origin, ['rev-parse', 'refs/tags/v1.0.1^{commit}']);
    expect(record).toMatchObject({ repo: 'acme/app', tag: 'v1.0.1', mode: 'pick', base: 'v1.0.0', sha: tagged, pedidos: [7], by: 'persona', state: 'running' });
    expect(publish).toHaveBeenCalledWith({ repo: 'acme/app' }, { tag: 'v1.0.1', title: 'v1.0.1', notes: expect.stringContaining('(#3)'), prerelease: false });
    expect(record.url).toBe(host.published().get('v1.0.1')?.url);
    expect(await listDeploys('acme/app')).toEqual([record]);
    expect(recordRelease).toHaveBeenCalledWith(expect.anything(), { repo: 'acme/app', tag: 'v1.0.1', prerelease: false, prs: [3], at: record.at });
    expect(writeSoon).toHaveBeenCalledWith(record);
  });

  it('does not list again a PR that went out in a release of picked PRs', async () => {
    await inRepo(() => publishRelease({ tag: 'v1.0.1', prs: [3], by: 'persona' }));
    const pending = await inRepo(() => pendingChanges());
    expect(pending.base?.tag).toBe('v1.0.1');
    expect(pending.changes.map((c) => c.pr)).toEqual([1, 2]);
  });

  it('refuses when what goes in changed since it was planned', async () => {
    const plan = await inRepo(() => planRelease({ tag: 'v1.1.0', prs: 'all' }));
    const seed = join(base, 'seed');
    await commit(seed, 'apps/web/c.txt', 'c\n', 'feat: c (#4)');
    await git(seed, ['push', '-q', 'origin', 'main']);
    await expect(inRepo(() => publishRelease({ tag: 'v1.1.0', prs: 'all', by: 'persona', fingerprint: plan.fingerprint }))).rejects.toThrow(
      /cambió desde que lo viste/,
    );
    expect(publish).not.toHaveBeenCalled();
  });

  it('keeps the record when the tag went up but the release failed', async () => {
    host.fake.failures.failNext('publishRelease', new IntegrationError('transient', 'HTTP 502'));
    await expect(inRepo(() => publishRelease({ tag: 'v1.1.0', prs: 'all', by: 'persona' }))).rejects.toThrow(/Se subió el tag v1.1.0/);
    expect((await listDeploys('acme/app'))[0]).toMatchObject({ tag: 'v1.1.0', releaseError: 'HTTP 502', state: 'running' });
  });
});

// A repo that merges PRs with a merge commit named after the PR's title,
// without its number: GitHub says which PR each merge commit is.
describe('a repo with merge commits', () => {
  beforeEach(async () => {
    const seed = join(base, 'seed');
    for (const [branch, file, n] of [
      ['feat/d', 'apps/web/d.txt', 4],
      ['feat/e', 'apps/api/e.txt', 5],
    ] as const) {
      await git(seed, ['checkout', '-q', '-b', branch, 'main']);
      await commit(seed, file, 'uno\n', `wip ${n}`);
      await commit(seed, file, 'dos\n', `wip ${n} bis`);
      await git(seed, ['checkout', '-q', 'main']);
      await git(seed, ['merge', '-q', '--no-ff', '-m', `feat: el cambio ${n}`, branch]);
    }
    await git(seed, ['push', '-q', 'origin', 'main']);
    const merges = (await git(seed, ['rev-list', '--first-parent', '-2', 'main'])).split('\n');
    await host.merged(4, 'Cambio cuatro', merges[1]);
    await host.merged(5, 'Cambio cinco', merges[0]);
  });

  it('lists one change per PR, by its merge commit, with the PR GitHub knows', async () => {
    const pending = await inRepo(() => pendingChanges());
    expect(pending.changes.map((c) => [c.pr, c.subject, c.files])).toEqual([
      [1, 'feat: a dice dos (#1)', ['apps/web/a.txt']],
      [2, 'feat: a dice tres (#2)', ['apps/web/a.txt']],
      [3, 'fix: agrega b (#3)', ['apps/api/b.txt']],
      [4, 'Cambio cuatro (#4)', ['apps/web/d.txt']],
      [5, 'Cambio cinco (#5)', ['apps/api/e.txt']],
    ]);
  });

  it("names a PR by its title, not by GitHub's merge commit subject (#997)", async () => {
    const seed = join(base, 'seed');
    await git(seed, ['checkout', '-q', '-b', 'feat/f', 'main']);
    await commit(seed, 'apps/web/f.txt', 'uno\n', 'wip 6');
    await git(seed, ['checkout', '-q', 'main']);
    await git(seed, ['merge', '-q', '--no-ff', '-m', 'Merge pull request #6 from persona/feat/f', 'feat/f']);
    await git(seed, ['push', '-q', 'origin', 'main']);
    await host.merged(6, 'Cambio seis', await git(seed, ['rev-parse', 'main']));

    const pending = await inRepo(() => pendingChanges());

    expect(pending.changes.at(-1)).toMatchObject({ pr: 6, subject: 'Cambio seis (#6)' });
  });

  it('picks a merged PR whole, and does not list it again after its release', async () => {
    const plan = await inRepo(() => planRelease({ tag: 'v1.0.1', prs: [5] }));
    expect(plan.problems).toEqual([]);
    expect(await git(clone, ['show', `${plan.target}:apps/api/e.txt`])).toBe('dos');
    await inRepo(() => publishRelease({ tag: 'v1.0.1', prs: [5], by: 'persona' }));
    expect((await inRepo(() => pendingChanges())).changes.map((c) => c.pr)).toEqual([1, 2, 3, 4]);
    // And another picked release on top of that one still leaves both out.
    await inRepo(() => publishRelease({ tag: 'v1.0.2', prs: [3], by: 'persona' }));
    expect((await inRepo(() => pendingChanges())).changes.map((c) => c.pr)).toEqual([1, 2, 4]);
  });
});

// A code host that doesn't publish releases (#970): deploying from ronin
// says so, and the tick finds nothing.
describe('a host without releases', () => {
  beforeEach(() => {
    host = new FakeHost('acme/app', { publishReleases: false });
  });

  it('says it cannot deploy, and finds no release made outside ronin', async () => {
    const pending = inRepo(() => pendingChanges());

    await expect(pending).rejects.toThrow(/no lee releases/);
    expect(await inRepo(() => recordFoundReleases())).toBe(0);
  });
});

describe('helpers', () => {
  it('reads the PR of a squash or a merge commit', () => {
    expect(prOf('fix: algo (#123)')).toBe(123);
    expect(prOf('Merge pull request #45 from acme/rama')).toBe(45);
    expect(prOf('chore: sin PR')).toBeNull();
  });

  it('knows the apps a file is in', () => {
    expect(appsOf(['apps/web/x.ts', 'packages/y.ts'], { web: 'apps/web', webx: 'apps/webx' })).toEqual(['web']);
  });

  it('takes tags GitHub and git take', () => {
    expect(['v1.2.3', 'rc20261018', 'v20261018-b'].every(validTag)).toBe(true);
    expect(['', '-v1', 'v1..2', 'v1.lock', 'a/b', 'v1 2'].some(validTag)).toBe(false);
  });
});

describe('releases made outside ronin (#462)', () => {
  const NOW = Date.parse('2026-10-24T12:00:00Z');
  const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

  beforeEach(async () => {
    // Someone tagged main's head on GitHub, an hour ago.
    await git(clone, ['tag', 'v1.0.1', 'origin/main']);
    await git(clone, ['push', '-q', 'origin', 'v1.0.1']);
  });

  it('records one with what it carried since the release before it, once', async () => {
    await host.release('v1.0.1', hoursAgo(1));

    expect(await inRepo(() => recordFoundReleases(NOW))).toBe(1);
    const [found] = await listDeploys();
    expect(found).toMatchObject({
      repo: 'acme/app',
      tag: 'v1.0.1',
      base: 'v1.0.0',
      by: FOUND_BY,
      state: 'running',
      pedidos: [7],
      url: host.published().get('v1.0.1')?.url,
      at: hoursAgo(1),
    });
    expect(found.changes.map((c) => c.pr)).toEqual([1, 2, 3]);
    expect(recordRelease).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tag: 'v1.0.1', prs: [1, 2, 3] }));
    expect(writeSoon).toHaveBeenCalledWith(found);
    expect(await inRepo(() => recordFoundReleases(NOW))).toBe(0);
  });

  it('leaves alone an old one, one before the newest ronin knows, and one ronin is publishing right now', async () => {
    await host.release('v1.0.1', hoursAgo(30));
    expect(await inRepo(() => recordFoundReleases(NOW))).toBe(0);
    host.published().delete('v1.0.1');
    await host.release('v1.0.1', hoursAgo(1));
    await addDeploy({
      repo: 'acme/app',
      tag: 'v2.0.0',
      prerelease: false,
      mode: 'all',
      base: null,
      sha: 'x',
      url: '',
      changes: [],
      pedidos: [],
      by: 'persona',
      at: hoursAgo(0.5),
      state: 'deployed',
    });
    expect(await inRepo(() => recordFoundReleases(NOW))).toBe(0);
    await inRepo(async () => {
      await tryLockResource('deploy-publish');
      try {
        expect(await recordFoundReleases(NOW)).toBe(0);
      } finally {
        await unlockResource('deploy-publish');
      }
    });
  });
});
