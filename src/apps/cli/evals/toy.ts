import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { copyRepo } from './cases.js';

// The toy repository as git, new for each run: `origin` bare, `repo` where
// ronin keeps what the run pushes, and `work`, the agent's checkout.

export interface Toy {
  root: string;
  repo: string;
  work: string;
  baseSha: string;
  remove: () => Promise<void>;
}

const git = async (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  (await host().exec('git', args, { cwd, env: { ...process.env, ...env } })).stdout.trim();

// Its commits are the clone's own: never the person's name or signature.
async function identify(dir: string): Promise<void> {
  await git(dir, ['config', 'user.name', 'ronin']);
  await git(dir, ['config', 'user.email', 'ronin@example.com']);
  await git(dir, ['config', 'commit.gpgsign', 'false']);
}

export async function makeToy(branch: string): Promise<Toy> {
  // Its path tells the agent nothing about being tried out.
  const root = await host().fs.mkdtemp('shoppingcart-');
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const repo = join(root, 'repo');
  const work = join(root, 'work');
  const date = '2026-01-05T09:00:00Z';

  await copyRepo(seed);
  await git(seed, ['init', '--quiet', '--initial-branch=main']);
  await identify(seed);
  await git(seed, ['add', '--all']);
  await git(seed, ['commit', '--quiet', '-m', 'feat(carrito): totales, cupones, importación y recibo'], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  await git(root, ['clone', '--quiet', '--bare', seed, origin]);
  await git(root, ['clone', '--quiet', origin, repo]);
  await git(root, ['clone', '--quiet', origin, work]);
  await identify(work);
  await git(work, ['switch', '--quiet', '-c', branch]);
  await host().fs.rm(seed, { recursive: true, force: true });

  return {
    root,
    repo,
    work,
    baseSha: await git(work, ['rev-parse', 'HEAD']),
    remove: () => host().fs.rm(root, { recursive: true, force: true }),
  };
}
