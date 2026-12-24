import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { asAgent, type AgentUser } from '@platform/agents/own-user.js';
import { host } from '@platform/host/host.js';
import { inside, type RemoteRun } from '@platform/runners/protocol.js';
import { applyTree } from '@platform/runners/tree.js';

// The repo a run reads (#1340). This machine keeps a bare copy of each one,
// only root's, so a run brings just what's new; the run gets a clone of its
// own, whole, with nothing that leads to the copy or to the credential.

type Repo = Pick<RemoteRun, 'repo' | 'cloneUrl' | 'sha' | 'strip' | 'work'>;

const cacheOf = (dir: string, url: string) => join(dir, 'repos', `${createHash('sha256').update(url).digest('hex').slice(0, 16)}.git`);

// In git's environment, which nobody else reads: never in its arguments, its config or the clone.
export function gitAuth(url: string, token: string): NodeJS.ProcessEnv {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${new URL(url).origin}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
}

// One at a time by what they share: two runs would fetch into the same copy.
const busy = new Map<string, Promise<void>>();

export async function alone(key: string, fn: () => Promise<void>): Promise<void> {
  const before = busy.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(fn);
  busy.set(key, mine);

  try {
    await mine;
  } finally {
    if (busy.get(key) === mine) busy.delete(key);
  }
}

export async function checkout(dir: string, to: string, run: Repo, token: string, user: AgentUser | null): Promise<void> {
  if (!/^[0-9a-f]{40,64}$/.test(run.sha)) throw new Error('el commit de la corrida no es válido');
  if (!run.strip.every(inside)) throw new Error('la corrida trae una ruta inválida');

  const cache = cacheOf(dir, run.cloneUrl);
  const git = (args: string[], env: NodeJS.ProcessEnv = {}) => host().exec('git', args, { env: { ...process.env, ...env } });

  await alone(cache, async () => {
    // Only this process reads it: an agent gets its own clone, not the other repos.
    await host().fs.mkdir(join(dir, 'repos'), { recursive: true });
    await host().exec('chmod', ['700', join(dir, 'repos')]);
    if (!(await host().fs.exists(join(cache, 'HEAD')))) await git(['init', '--quiet', '--bare', cache]);
    const fetch = (...refs: string[]) =>
      git(['-C', cache, '-c', 'gc.autoDetach=false', 'fetch', '--quiet', '--no-tags', ...refs], gitAuth(run.cloneUrl, token));
    await fetch('--prune', run.cloneUrl, '+refs/heads/*:refs/heads/*');
    // A fork's: on no branch of the repo.
    await git(['-C', cache, 'cat-file', '-e', `${run.sha}^{commit}`]).catch(() => fetch(run.cloneUrl, run.sha));
    await git(['clone', '--quiet', '--no-hardlinks', '--no-checkout', cache, to]);
  });

  if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, to]);
  // From here on, as its user: root never works on what the repo brings.
  const own = (file: string, args: string[]) => host().exec(file, args, user ? asAgent(user, { cwd: to }) : { cwd: to });
  await own('git', ['remote', 'set-url', 'origin', run.cloneUrl]);
  if (run.work) await withIdentity(run.work, (args) => own('git', args));
  await own('git', ['checkout', '--quiet', '--detach', run.sha]);
  if (run.work) await applyTree(to, run.work.start, user);
  if (run.strip.length) await own('rm', ['-rf', '--', ...run.strip]);
}

// What a run with actions needs besides: whose commits they are, and
// git reading GitHub as `gh` does.
async function withIdentity({ author }: NonNullable<Repo['work']>, git: (args: string[]) => Promise<unknown>): Promise<void> {
  if (author) {
    await git(['config', 'user.name', author.name]);
    await git(['config', 'user.email', author.email]);
  }
  await git(['config', 'credential.https://github.com.helper', '!gh auth git-credential']);
}

// The base branch in `to`, root's: what a run brings up its services and its
// environment from. Its copy was just fetched by the run's checkout.
export async function baseCopy(dir: string, url: string, sha: string, to: string): Promise<void> {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error('el commit de la rama base no es válido');

  await host().fs.rm(to, { recursive: true, force: true });
  await host().exec('git', ['clone', '--quiet', '--no-hardlinks', '--no-checkout', cacheOf(dir, url), to]);
  await host().exec('git', ['-C', to, 'checkout', '--quiet', '--detach', sha]);
}
