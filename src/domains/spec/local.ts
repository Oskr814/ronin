import { join } from 'node:path';
import type { Db } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import { workspaceOf } from '@platform/integrations/registry/credentials.js';
import { changedPaths, pendingFiles, restore, snapshot, type LiveCheckout } from '@platform/git/live-checkout.js';
import { commitSpecCheckout, ensureSpecRepo, specCheckout, startSpecBranch, takeSpecHead, type SpecCheckout } from '@platform/git/spec-repo.js';
import type { SpecFile, SpecOps } from './types.js';
import type { SpecSession } from './store.js';
import { specDirFor } from './turn.js';

// A spec in the workspace's specs git (#1141), not in a branch of the
// product repo. The agent works where it did: in a clone of the product
// repo at its base, where it reads the code, with no branch of its own and
// nothing pushed. The spec's folder is in a clone of the spec's branch of
// the specs git, inside that one, in SPEC_MOUNT, which the product's git
// ignores: the agent writes there as before, and each answer that changes
// it is a commit on the spec's branch.

export const SPEC_MOUNT = '.ronin-spec';
// Without a workspace (a repo of no project), the specs of all such repos.
const NO_WORKSPACE = 'sin-workspace';

// The workspace's folder in config.specsDir: by its id, which a rename keeps.
export async function specRepoOf(db: Db, repo: string): Promise<string> {
  const workspace = await workspaceOf(db, repo);

  return workspace ? String(workspace.id) : NO_WORKSPACE;
}

// The spec's folder as the agent sees it, from the product checkout: the
// repo's name (a workspace has several), and the date and topic, as before.
export function localSpecDir(repo: string, title: string, today = new Date()): string {
  const name = repo.split('/').pop()!;
  const folder = specDirFor('', title, today).split('/').pop()!;

  return `${SPEC_MOUNT}/${name}/${folder}`;
}

// The folder, or the next free one (-2, -3…) when another spec of the
// workspace has it: two specs in one folder would clash when approved.
export async function freeSpecDir(db: Db, specRepo: string, dir: string): Promise<string> {
  const taken = new Set(
    (await db.selectFrom('spec_sessions').select('spec_dir').where('spec_repo', '=', specRepo).where('spec_dir', 'like', `${dir}%`).execute()).map(
      (r) => r.spec_dir,
    ),
  );
  let free = dir;
  for (let n = 2; taken.has(free); n++) free = `${dir}-${n}`;

  return free;
}

// The same folder in the specs git.
export const folderInRepo = (specDir: string) => specDir.replace(new RegExp(`^${SPEC_MOUNT.replace('.', '\\.')}/`), '');

// A session's branch: by its id, so another spec of the same issue, later, starts over.
export const localBranchOf = (sessionId: string) => `spec/${sessionId}`;

export interface LocalSpec {
  repo: string;
  branch: string;
  checkout: SpecCheckout;
  // Where the branch started: the draft is what changed since.
  base: string;
}

// The spec's clone inside the product checkout, made the first time, and
// the product's git told to leave it out. A restart keeps it.
export async function readyLocalSpec(product: LiveCheckout, row: SpecSession): Promise<LocalSpec> {
  const repo = await ensureSpecRepo(row.specRepo!);
  const branch = localBranchOf(row.id);
  const dir = join(product.dir, SPEC_MOUNT);
  const start = await startSpecBranch(repo, branch);
  const base = row.baseSha ?? start;
  if (await host().fs.exists(join(dir, '.git'))) return { repo, branch, checkout: { dir, user: product.user }, base };

  await excludeMount(product);
  const checkout = await specCheckout(repo, branch, dir, product.user);

  return { repo, branch, checkout, base };
}

async function excludeMount(c: LiveCheckout): Promise<void> {
  const path = (await host().exec('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: c.dir })).stdout.trim();
  const file = path.startsWith('/') ? path : join(c.dir, path);
  const now = await host()
    .fs.readFile(file, 'utf8')
    .catch(() => '');
  if (now.split('\n').includes(`/${SPEC_MOUNT}*`)) return;

  await host().fs.mkdir(join(file, '..'), { recursive: true });
  await host().fs.writeFile(file, `${now}${now && !now.endsWith('\n') ? '\n' : ''}/${SPEC_MOUNT}*\n`);
}

const PREFIX = `${SPEC_MOUNT}/`;
const SEP = ':';

// What the draft's files are, before ops.ts reads their content.
export type DraftFile = Omit<SpecFile, 'content'>;

// The checkout's part of SpecOps, on both clones: a photo is both trees, a
// path in the spec's clone goes with SPEC_MOUNT before it, and publishing
// is a commit on the spec's branch.
export function localOps(
  product: LiveCheckout,
  spec: LocalSpec,
  row: SpecSession,
): Pick<SpecOps, 'snapshot' | 'changedPaths' | 'restore' | 'publish' | 'sync'> & { draft(tree: string, changedIn: Map<string, number>): Promise<DraftFile[]> } {
  const c: LiveCheckout = { dir: spec.checkout.dir, repo: spec.repo, user: spec.checkout.user };
  const folder = folderInRepo(row.specDir);
  const split = (photo: string) => {
    const [p, s] = photo.split(SEP);
    return { p: p!, s: s! };
  };
  const inSpec = (paths: string[]) => paths.filter((x) => x.startsWith(PREFIX)).map((x) => x.slice(PREFIX.length));

  return {
    snapshot: async () => `${await snapshot(product)}${SEP}${await snapshot(c)}`,
    changedPaths: async (from, to) => {
      const [a, b] = [split(from), split(to)];
      const outside = (await changedPaths(product, a.p, b.p)).filter((x) => !x.startsWith(PREFIX));

      return [...outside, ...(await changedPaths(c, a.s, b.s)).map((x) => PREFIX + x)];
    },
    restore: async (photo, paths) => {
      const { p, s } = split(photo);
      await restore(
        product,
        p,
        paths.filter((x) => !x.startsWith(PREFIX)),
      );
      await restore(c, s, inSpec(paths));
    },
    draft: async (photo, changedIn) => {
      const { s } = split(photo);
      const inFolder = (await changedPaths(c, spec.base, s)).filter((x) => x.startsWith(`${folder}/`));
      const touched = new Map(inFolder.map((x) => [x, changedIn.has(PREFIX + x) ? [changedIn.get(PREFIX + x)!] : []]));
      const files = await pendingFiles(c, spec.base, s, touched);

      return files.map(({ requests, ...f }): DraftFile => ({ ...f, path: PREFIX + f.path, changedIn: requests[0] ?? null }));
    },
    // The folder's changes as a commit on the spec's branch: its SHA, or
    // null when the branch didn't move. `expected`: the branch's head as
    // ronin last took it (null: where it started). A commit an earlier
    // answer couldn't take goes with this one.
    publish: async (message, expected) => {
      const from = expected ?? spec.base;
      await commitSpecCheckout(spec.checkout, folder, message);
      const head = await takeSpecHead(spec.repo, spec.branch, spec.checkout, from);

      return head === from ? null : head;
    },
    // Nobody else writes to the branch.
    sync: async () => {},
  };
}
