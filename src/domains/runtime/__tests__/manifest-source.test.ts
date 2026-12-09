import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { loadAppDefinition, manifestAt, manifestIn, repoAppPaths, storedManifest } from '../manifest.js';

// Where a repo's manifest comes from (#925): its own ronin.app.json, which
// wins whole, and otherwise the one ronin keeps for it.

const app = (path: string) =>
  JSON.stringify({
    apps: {
      web: {
        path,
        steps: [{ start: 'npm run dev', name: 'web' }],
        baseUrl: 'http://127.0.0.1:3000',
        users: [{ role: 'admin', username: 'admin@example.com', password: 'seed' }],
        login: [{ goto: '/login' }],
      },
    },
  });
const STORED = { text: app('ronin/web'), by: 'jefa', at: '2026-12-09T14:02:00.000Z' };

let dir: string;
let withFile: string;
let withoutFile: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-manifest-source-'));
  withFile = join(dir, 'with');
  withoutFile = join(dir, 'without');
  for (const repo of [withFile, withoutFile]) {
    execFileSync('mkdir', ['-p', repo]);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'test');
    await writeFile(join(repo, 'README.md'), 'hola');
    if (repo === withFile) await writeFile(join(repo, 'ronin.app.json'), app('repo/web'));
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
  }
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const entry = (productRepoPath: string, stored = true): RepoEntry => ({
  productRepo: 'northwind/shoppingcart',
  productRepoPath,
  worktreeBaseRef: 'main',
  ...(stored ? { appManifest: STORED } : {}),
});

describe('the manifest of a repo', () => {
  it("is the repo's own when it has one, even with one kept in ronin", async () => {
    const repo = entry(withFile);

    const [at, inDir, paths] = await Promise.all([manifestAt('main', repo), manifestIn(withFile, repo), repoAppPaths(repo)]);

    expect(at).toEqual({ raw: app('repo/web'), from: 'repo' });
    expect(inDir?.from).toBe('repo');
    expect(paths).toEqual({ web: 'repo/web' });
  });

  it("is ronin's when the repo has none", async () => {
    const repo = entry(withoutFile);

    const [at, inDir, paths] = await Promise.all([manifestAt('main', repo), manifestIn(withoutFile, repo), repoAppPaths(repo)]);

    expect(at).toEqual({ raw: STORED.text, from: 'ronin' });
    expect(inDir).toEqual({ raw: STORED.text, from: 'ronin' });
    expect(paths).toEqual({ web: 'ronin/web' });
  });

  it('is none when neither has one', async () => {
    const repo = entry(withoutFile, false);

    const [at, paths] = await Promise.all([manifestAt('main', repo), repoAppPaths(repo)]);

    expect(at).toBeNull();
    expect(storedManifest(repo)).toBeNull();
    expect(paths).toEqual({});
  });

  it("brings an app up from ronin's in a checkout without the file, the active repo's", async () => {
    const definition = await withActiveRepo(entry(withoutFile), () => loadAppDefinition(withoutFile, 'web'));

    expect(definition.path).toBe('ronin/web');
    await expect(withActiveRepo(entry(withoutFile, false), () => loadAppDefinition(withoutFile, 'web'))).rejects.toThrow(/ni uno guardado en ronin/);
  });
});
