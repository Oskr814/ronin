import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { config } from '../config/config.js';
import { host } from '../host/host.js';
import { asAgent, type AgentUser } from '../agents/agent-user.js';
import { splitPatch } from './live-checkout.js';

// The specs' files (#1141): a git of their own per workspace, bare and with
// no remote, in ronin's data (config.specsDir), which agents can't read.
// Each spec is a folder of it and has a branch; `main` holds the approved
// ones and the imported ones. The agent writes in a clone of its spec's
// branch, of its own user (as with agent-clones.ts): made from a bundle
// root writes, and its commits come back the other way, in a bundle the
// agent's user writes and root fetches (as live-checkout's takeHead). Two
// specs at once touch different branches: nothing to lock but `main`,
// which moves only with a compare-and-swap (git update-ref).

// ronin's commits: the repo has no config of its own for them.
const IDENTITY = ['-c', 'user.name=ronin', '-c', 'user.email=ronin@localhost'];
const MAX_BUFFER = 32 * 1024 * 1024;
// A workspace's slug: the folder's name.
const WORKSPACE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const NO_SHA = '0'.repeat(40);

export class SpecBranchMoved extends Error {}
export class SpecMergeConflict extends Error {}

// Where the agent writes: its clone, and the user it runs as (null: ronin's own).
export interface SpecCheckout {
  dir: string;
  user: AgentUser | null;
}

export interface SpecCommit {
  sha: string;
  subject: string;
  author: string;
  at: string;
  files: string[];
}

export interface SpecFile {
  path: string;
  content: string;
}

export interface SpecChange {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  previousPath?: string;
  patch: string;
}

const rootGit = async (repo: string, args: string[]): Promise<string> => (await host().exec('git', args, { cwd: repo, maxBuffer: MAX_BUFFER })).stdout;

const checkoutGit = async (c: SpecCheckout, args: string[]): Promise<string> => {
  const opts = { cwd: c.dir, maxBuffer: MAX_BUFFER };

  return (await host().exec('git', args, c.user ? asAgent(c.user, opts) : opts)).stdout;
};

const refOf = async (repo: string, ref: string): Promise<string | null> =>
  (await rootGit(repo, ['rev-parse', '--verify', '--quiet', ref]).catch(() => '')).trim() || null;

async function checkBranch(branch: string): Promise<void> {
  await host()
    .exec('git', ['check-ref-format', '--branch', branch])
    .catch(() => {
      throw new Error(`«${branch}» no sirve como rama de un spec`);
    });
}

export function specRepoDir(workspace: string): string {
  if (!WORKSPACE_RE.test(workspace)) throw new Error(`«${workspace}» no sirve como nombre de la carpeta de los specs`);

  return join(config.specsDir, workspace);
}

// The workspace's repo, made the first time with `main` on an empty commit:
// every spec's branch starts from a commit.
export async function ensureSpecRepo(workspace: string): Promise<string> {
  const repo = specRepoDir(workspace);
  if (await refOf(repo, 'refs/heads/main')) return repo;

  await host().fs.mkdir(repo, { recursive: true });
  await rootGit(repo, ['init', '--quiet', '--bare', '-b', 'main']);
  const emptyTree = (await rootGit(repo, ['hash-object', '-t', 'tree', '-w', '/dev/null'])).trim();
  const first = (await rootGit(repo, [...IDENTITY, 'commit-tree', emptyTree, '-m', 'Los specs del workspace'])).trim();
  // Another process may have made it meanwhile: its `main` stays.
  await rootGit(repo, ['update-ref', 'refs/heads/main', first, NO_SHA]).catch(() => {});

  return repo;
}

// The spec's branch, from `main` the first time: its head.
export async function startSpecBranch(repo: string, branch: string): Promise<string> {
  await checkBranch(branch);
  const head = await refOf(repo, `refs/heads/${branch}`);
  if (head) return head;

  const main = await refOf(repo, 'refs/heads/main');
  if (!main) throw new Error(`el repositorio de los specs ${repo} no tiene main`);
  await rootGit(repo, ['update-ref', `refs/heads/${branch}`, main, NO_SHA]).catch(() => {});

  return (await refOf(repo, `refs/heads/${branch}`))!;
}

// A clone of the spec's branch in `dir`, of `user` when there is one, from a
// bundle next to it that only that user reads, gone once cloned.
export async function specCheckout(repo: string, branch: string, dir: string, user: AgentUser | null): Promise<SpecCheckout> {
  await checkBranch(branch);
  const bundle = `${dir}.seed.bundle`;
  await host().fs.rm(dir, { recursive: true, force: true });
  await host().fs.mkdir(dir, { recursive: true });
  await rootGit(repo, ['bundle', 'create', '--quiet', bundle, `refs/heads/${branch}`]);
  try {
    if (user) {
      await host().exec('chown', [`${user.uid}:${user.gid}`, dir, bundle]);
      await host().exec('chmod', ['700', dir]);
      await host().exec('chmod', ['600', bundle]);
    }
    const c = { dir, user };
    await checkoutGit(c, ['clone', '--quiet', '--branch', branch, bundle, '.']);
    // Its origin was the bundle: its commits go back by takeSpecHead.
    await checkoutGit(c, ['remote', 'remove', 'origin']);

    return c;
  } finally {
    await host()
      .fs.rm(bundle, { force: true })
      .catch(() => {});
  }
}

// The folder's changes as one commit in the clone: its SHA, or null when
// there was nothing to commit.
export async function commitSpecCheckout(c: SpecCheckout, folder: string, message: string): Promise<string | null> {
  await checkoutGit(c, ['add', '-A', '--', folder]);
  const staged = (await checkoutGit(c, ['diff', '--cached', '--name-only'])).trim();
  if (!staged) return null;

  await checkoutGit(c, [...IDENTITY, 'commit', '--quiet', '-m', message]);

  return (await checkoutGit(c, ['rev-parse', 'HEAD'])).trim();
}

// The clone's HEAD as the spec's branch, if the branch is still at
// `expected` (the head ronin gave the clone, or took from it last):
// another head there refuses it, with the branch as it was.
export async function takeSpecHead(repo: string, branch: string, c: SpecCheckout, expected: string): Promise<string> {
  const bundle = join(c.dir, '.git', 'ronin-spec.bundle');
  const head = (await checkoutGit(c, ['rev-parse', 'HEAD'])).trim();
  if (head === expected) return head;

  await checkoutGit(c, ['bundle', 'create', '--quiet', bundle, 'HEAD', `^${expected}`]);
  const tmp = `refs/ronin/spec/${randomBytes(6).toString('hex')}`;
  try {
    await rootGit(repo, ['fetch', '--quiet', '--no-tags', bundle, `+HEAD:${tmp}`]);
    const sha = (await rootGit(repo, ['rev-parse', tmp])).trim();
    await rootGit(repo, ['update-ref', `refs/heads/${branch}`, sha, expected]).catch(() => {
      throw new SpecBranchMoved(`la rama ${branch} ya no está en ${expected.slice(0, 7)}`);
    });

    return sha;
  } finally {
    await rootGit(repo, ['update-ref', '-d', tmp]).catch(() => {});
    await host()
      .fs.rm(bundle, { force: true })
      .catch(() => {});
  }
}

// The commits that touched the folder, the newest first.
export async function specHistory(repo: string, ref: string, folder: string): Promise<SpecCommit[]> {
  const out = await rootGit(repo, ['log', '--format=%x1e%H%x00%s%x00%an%x00%aI', '--name-only', ref, '--', folder]);

  return out
    .split('\x1e')
    .slice(1)
    .map((record) => {
      const [head, ...rest] = record.split('\n');
      const [sha, subject, author, at] = head.split('\0');

      return { sha, subject, author, at, files: rest.filter(Boolean) };
    });
}

// The folder's files as they are at `ref`.
export async function specFilesAt(repo: string, ref: string, folder: string): Promise<SpecFile[]> {
  const paths = (await rootGit(repo, ['ls-tree', '-r', '-z', '--name-only', ref, '--', folder])).split('\0').filter(Boolean);

  return Promise.all(paths.map(async (path) => ({ path, content: await rootGit(repo, ['show', `${ref}:${path}`]) })));
}

const STATUS: Record<string, SpecChange['status']> = { A: 'added', M: 'modified', D: 'removed', R: 'renamed' };

// What one commit changed in the folder, each file with its patch. A merge
// is read against `main` before it.
export async function specCommitChanges(repo: string, sha: string, folder: string): Promise<SpecChange[]> {
  const show = ['show', '--format=', '--diff-merges=first-parent', '-M'];
  const names = (await rootGit(repo, [...show, '--name-status', '-z', sha, '--', folder])).split('\0').filter(Boolean);
  const patches = splitPatch(await rootGit(repo, [...show, '--patch', sha, '--', folder]));
  const changes: SpecChange[] = [];
  for (let i = 0; i < names.length;) {
    const code = names[i++];
    const status = STATUS[code[0]] ?? 'modified';
    const previousPath = status === 'renamed' ? names[i++] : undefined;
    const path = names[i++];
    changes.push({ path, status, ...(previousPath ? { previousPath } : {}), patch: patches.get(path) ?? '' });
  }

  return changes;
}

// The spec's branch into `main` (approving it): a merge commit, written
// without a checkout. Each spec has its own folder, so it doesn't clash;
// one that does is refused. `main` moved by another merge meanwhile: once
// more, on top of it.
export async function mergeSpecBranch(repo: string, branch: string, message: string): Promise<string> {
  const head = await refOf(repo, `refs/heads/${branch}`);
  if (!head) throw new Error(`el repositorio de los specs no tiene la rama ${branch}`);

  for (let attempt = 0; ; attempt++) {
    const main = (await refOf(repo, 'refs/heads/main'))!;
    const merged = await rootGit(repo, ['merge-base', '--is-ancestor', head, main]).then(
      () => true,
      () => false,
    );
    if (merged) return main;

    const tree = await rootGit(repo, ['merge-tree', '--write-tree', main, head]).catch(() => {
      throw new SpecMergeConflict(`la rama ${branch} choca con main`);
    });
    const commit = (await rootGit(repo, [...IDENTITY, 'commit-tree', tree.split('\n')[0].trim(), '-p', main, '-p', head, '-m', message])).trim();
    const moved = await rootGit(repo, ['update-ref', 'refs/heads/main', commit, main]).then(
      () => false,
      () => true,
    );
    if (!moved) return commit;
    if (attempt >= 2) throw new Error('main del repositorio de los specs se movió tres veces seguidas');
  }
}

export async function dropSpecBranch(repo: string, branch: string): Promise<void> {
  await rootGit(repo, ['update-ref', '-d', `refs/heads/${branch}`]).catch(() => {});
}
