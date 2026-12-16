import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GithubClient } from '../client.js';
import { SimGit } from './git.js';
import { startGithubSimulator, type RunningSimulator } from './server.js';

// The simulated GitHub keeps the code in bare git repos and serves them over
// HTTP: a clone, a push and a forced push, as against github.com.

const REPO = 'northwind/shoppingcart';

// Async: the simulator answers from this same process, so a sync git call would block it.
const run = promisify(execFile);

// Without the machine's git configuration (an insteadOf would send the clone elsewhere).
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'Persona',
  GIT_AUTHOR_EMAIL: 'persona@gmail.com',
  GIT_COMMITTER_NAME: 'Persona',
  GIT_COMMITTER_EMAIL: 'persona@gmail.com',
};

const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd, env })).stdout.trim();

let root: string;
let work: string;
let gh: RunningSimulator;
let ana: GithubClient;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ronin-sim-git-'));
  work = mkdtempSync(join(tmpdir(), 'ronin-sim-work-'));
  gh = await startGithubSimulator({ gitRoot: root });
  ana = new GithubClient({ token: gh.sim.addUser('ana').token, baseUrl: gh.url });
  gh.sim.addRepo(REPO, { files: { 'README.md': 'hola\n' } });
});

afterEach(async () => {
  await gh.stop();
  rmSync(root, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const clone = async () => {
  await git(work, 'clone', `${gh.url}/git/${REPO}.git`, 'repo');

  return join(work, 'repo');
};

const commitFile = async (dir: string, path: string, text: string, message: string) => {
  writeFileSync(join(dir, path), text);
  await git(dir, 'add', path);
  await git(dir, 'commit', '-m', message);

  return git(dir, 'rev-parse', 'HEAD');
};

describe('simulador de GitHub: git por HTTP', () => {
  it('clones a repo over http', async () => {
    const dir = await clone();

    const readme = readFileSync(join(dir, 'README.md'), 'utf8');

    expect(readme).toBe('hola\n');
  });

  it('moves an open pull request to the pushed head and marks its check', async () => {
    const dir = await clone();
    await git(dir, 'checkout', '-b', 'demo');
    await commitFile(dir, 'a.txt', 'uno\n', 'Uno');
    await git(dir, 'push', '-u', 'origin', 'demo');
    const pr = gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'Demo', head: 'demo', base: 'main' });
    const sha = await commitFile(dir, 'a.txt', 'dos\n', 'Dos');

    await git(dir, 'push');
    const checks = await ana.rest<{ check_runs: { name: string; conclusion: string }[] }>('GET', `/repos/${REPO}/commits/${sha}/check-runs`);

    expect(gh.sim.pull(REPO, pr.number).pull.headSha).toBe(sha);
    expect(gh.sim.repo(REPO).branches.get('demo')).toBe(sha);
    expect(checks.data.check_runs).toEqual([expect.objectContaining({ name: 'ci', conclusion: 'success' })]);
  });

  it('takes a forced push', async () => {
    const dir = await clone();
    await git(dir, 'checkout', '-b', 'demo');
    const first = await commitFile(dir, 'a.txt', 'uno\n', 'Uno');
    await git(dir, 'push', '-u', 'origin', 'demo');
    const pr = gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'Demo', head: 'demo', base: 'main' });
    writeFileSync(join(dir, 'a.txt'), 'otro\n');
    await git(dir, 'commit', '-a', '--amend', '-m', 'Otro');
    const sha = await git(dir, 'rev-parse', 'HEAD');

    await git(dir, 'push', '--force-with-lease');
    const files = await ana.rest<{ filename: string; patch: string }[]>('GET', `/repos/${REPO}/pulls/${pr.number}/files`);

    expect(sha).not.toBe(first);
    expect(gh.sim.pull(REPO, pr.number).pull.headSha).toBe(sha);
    expect(gh.sim.git!.isAncestor(REPO, first, sha)).toBe(false);
    expect(files.data.map((f) => [f.filename, f.patch])).toEqual([['a.txt', '@@ -0,0 +1 @@\n+otro']]);
  });

  it('takes a branch rebased on a new base, in the same pull request', async () => {
    const dir = await clone();
    await git(dir, 'checkout', '-b', 'demo');
    const first = await commitFile(dir, 'a.txt', 'uno\n', 'Uno');
    await git(dir, 'push', '-u', 'origin', 'demo');
    const pr = gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'Demo', head: 'demo', base: 'main' });
    const main = gh.sim.git!.commit(REPO, 'main', { 'README.md': 'hola mundo\n' }, 'Cambia el README');
    gh.sim.syncRefs(REPO);
    await git(dir, 'fetch', 'origin');
    await git(dir, 'rebase', 'origin/main');
    const sha = await git(dir, 'rev-parse', 'HEAD');

    await git(dir, 'push', '--force-with-lease');
    const files = await ana.rest<{ filename: string }[]>('GET', `/repos/${REPO}/pulls/${pr.number}/files`);
    const pull = await ana.rest<{ head: { sha: string }; base: { sha: string } }>('GET', `/repos/${REPO}/pulls/${pr.number}`);

    expect(sha).not.toBe(first);
    expect(gh.sim.git!.isAncestor(REPO, main, sha)).toBe(true);
    expect(pull.data.head.sha).toBe(sha);
    expect(pull.data.base.sha).toBe(main);
    expect(files.data.map((f) => f.filename)).toEqual(['a.txt']);
  });

  it('takes a push bigger than git sends in one piece', async () => {
    const dir = await clone();
    const sha = await commitFile(dir, 'big.bin', randomBytes(3 * 1024 * 1024).toString('base64'), 'Grande');

    await git(dir, 'push');
    await git(work, 'clone', `${gh.url}/git/${REPO}.git`, 'again');

    expect(gh.sim.repo(REPO).branches.get('main')).toBe(sha);
    expect(await git(join(work, 'again'), 'rev-parse', 'HEAD')).toBe(sha);
  });

  it('commits a push of a world without files, and keeps its sha in the branch', async () => {
    const before = gh.sim.repo(REPO).branches.get('main');

    const sha = gh.sim.push(REPO, 'feature/a');

    expect(sha).not.toBe(before);
    expect(gh.sim.repo(REPO).branches.get('feature/a')).toBe(sha);
    expect(gh.sim.git!.isAncestor(REPO, before!, sha)).toBe(true);
  });
});

// The http-backends this process has running now.
const backends = async () => {
  try {
    return (await run('pgrep', ['-P', String(process.pid), '-f', 'http-backend'])).stdout.trim().split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};

describe('simulador de GitHub: git por HTTP, cuando algo falla', () => {
  it('answers 500 and keeps serving when git cannot start', async () => {
    const path = process.env.PATH;
    process.env.PATH = '/nonexistent';

    const failed = await fetch(`${gh.url}/git/${REPO}.git/info/refs?service=git-upload-pack`, { signal: AbortSignal.timeout(2000) }).finally(
      () => (process.env.PATH = path),
    );
    const after = await clone();

    expect(failed.status).toBe(500);
    expect(readFileSync(join(after, 'README.md'), 'utf8')).toBe('hola\n');
  });

  it('stops http-backend when the client goes away in the middle of a push', async () => {
    const url = new URL(`${gh.url}/git/${REPO}.git/git-receive-pack`);
    const req = request(url, { method: 'POST', headers: { 'content-type': 'application/x-git-receive-pack-request' } });
    req.on('error', () => undefined);
    // Half a command: receive-pack waits for the rest.
    req.write(`0098${'0'.repeat(40)} `);
    await vi.waitFor(async () => expect(await backends()).toBe(1), { timeout: 3000 });

    req.destroy();

    await vi.waitFor(async () => expect(await backends()).toBe(0), { timeout: 3000 });
  });

  it('takes a gitRoot relative to the working directory', async () => {
    const other = await startGithubSimulator({ gitRoot: relative(process.cwd(), join(root, 'relative')) });
    other.sim.addRepo(REPO, { files: { 'README.md': 'relativo\n' } });

    await git(work, 'clone', `${other.url}/git/${REPO}.git`, 'rel').finally(() => other.stop());

    expect(readFileSync(join(work, 'rel', 'README.md'), 'utf8')).toBe('relativo\n');
  });
});

describe('SimGit: nombres', () => {
  it('no resuelve un repositorio fuera de su raíz', () => {
    const sim = new SimGit('/tmp/ronin-sim-root');

    expect(() => sim.dirOf('../x')).toThrow('fuera');
    expect(() => sim.dirOf('a/../../x')).toThrow('fuera');
    expect(sim.dirOf('northwind/shoppingcart')).toBe('/tmp/ronin-sim-root/northwind/shoppingcart.git');
  });
});
