import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { asAgent, type AgentUser } from '@platform/agents/agent-user.js';

// A checkout of a live-edit session (domains/previews/live-edit): its folder, the
// repo's shared clone and the agent's user that owns it.
export interface LiveCheckout {
  dir: string;
  // The shared clone of the repo, root's.
  repo: string;
  user: AgentUser | null;
}

// A pending change, as the dashboard's Archivos shows it.
export interface LiveFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  // The requests that touched it, by number.
  requests: number[];
}

// The preview's checkout, as a live session works on it (#752): the agent
// edits its files, and ronin reads what changed, takes photos of it to undo
// a request, puts it back as the PR's head, or makes the one commit that
// finishes the session. All of it as the checkout's own user when it has one
// (agent-user.ts): ronin never runs its own git in an agent's clone. The
// commit goes to GitHub the way an agent's push does (actions/executors.ts):
// a bundle the agent's user writes, fetched into the shared repo, and pushed
// from there with a lease.

export const MAX_PATCH_CHARS = 200_000;

async function git(c: Pick<LiveCheckout, 'dir' | 'user'>, args: string[], env: Record<string, string> = {}): Promise<string> {
  const opts = { cwd: c.dir, maxBuffer: 64 * 1024 * 1024 };
  const { stdout } = await host().exec('git', args, c.user ? asAgent(c.user, { ...opts, env }) : { ...opts, env: { ...process.env, ...env } });

  return stdout;
}

const rootGit = async (repo: string, args: string[]) => (await host().exec('git', args, { cwd: repo })).stdout.trim();

async function gitDir(c: LiveCheckout): Promise<string> {
  return (await git(c, ['rev-parse', '--absolute-git-dir'])).trim();
}

// The tree of what the checkout has now, new files included and ignored
// ones left out (node_modules, the app's build): a photo of the moment,
// through an index of its own, so the checkout's own index isn't touched.
export async function snapshot(c: LiveCheckout): Promise<string> {
  const index = join(await gitDir(c), `ronin-live-index-${randomBytes(4).toString('hex')}`);
  try {
    await git(c, ['read-tree', 'HEAD'], { GIT_INDEX_FILE: index });
    await git(c, ['add', '-A'], { GIT_INDEX_FILE: index });

    return (await git(c, ['write-tree'], { GIT_INDEX_FILE: index })).trim();
  } finally {
    await host().fs.rm(index, { force: true });
  }
}

// The paths that differ between two photos.
export async function changedPaths(c: LiveCheckout, from: string, to: string): Promise<string[]> {
  if (from === to) return [];

  return (await git(c, ['diff', '--name-only', '-z', from, to])).split('\0').filter(Boolean);
}

// Back to a photo, for `paths` only (the ones the session's agent wrote,
// never what the dev server makes on its own): those that changed since, as
// they were, and the ones made since, gone.
export async function restore(c: LiveCheckout, tree: string, paths: string[]): Promise<void> {
  if (!paths.length) return;
  const now = await snapshot(c);
  if (now === tree) return;

  const names = async (filter: string) =>
    (await git(c, ['diff', '--name-only', '-z', `--diff-filter=${filter}`, tree, now, '--', ...paths])).split('\0').filter(Boolean);
  const added = await names('A');
  const back = await names('DMT');
  if (back.length) {
    const index = join(await gitDir(c), `ronin-live-index-${randomBytes(4).toString('hex')}`);
    try {
      await git(c, ['read-tree', tree], { GIT_INDEX_FILE: index });
      await git(c, ['checkout-index', '-f', '--', ...back], { GIT_INDEX_FILE: index });
    } finally {
      await host().fs.rm(index, { force: true });
    }
  }
  for (const path of added) await removeFile(c, path);
}

async function removeFile(c: LiveCheckout, path: string): Promise<void> {
  const full = join(c.dir, path);
  if (c.user) await host().exec('rm', ['-f', '--', full], asAgent(c.user, { cwd: c.dir }));
  else await host().fs.rm(full, { force: true });
}

// The pending changes against the PR's head, file by file, for the
// dashboard: the paths the session's agent wrote (`touched`, with the
// requests that wrote each), not what the dev server leaves around.
export async function pendingFiles(c: LiveCheckout, base: string, tree: string, touched: Map<string, number[]>): Promise<LiveFile[]> {
  const paths = [...touched.keys()];
  if (!tree || !paths.length) return [];

  return (await filesBetween(c, base, tree, paths)).map((f) => ({ ...f, requests: touched.get(f.path) ?? [] }));
}

// What changes from one tree to another, file by file; `paths`, only those.
export async function filesBetween(
  c: Pick<LiveCheckout, 'dir' | 'user'>,
  base: string,
  tree: string,
  paths: string[] = [],
): Promise<Array<Omit<LiveFile, 'requests'>>> {
  const diff = (args: string[]) => git(c, ['diff', ...args, '--no-renames', '--no-ext-diff', '--no-textconv', base, tree, '--', ...paths]);
  const numstat = await diff(['--numstat', '-z']);
  const status = await diff(['--name-status', '-z']);
  const patches = splitPatch(await diff(['--no-color']));

  const kinds = new Map<string, LiveFile['status']>();
  const parts = status.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < parts.length; i += 2) kinds.set(parts[i + 1]!, parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'removed' : 'modified');

  return numstat
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [add, del, path] = line.split('\t') as [string, string, string];
      const patch = patches.get(path) ?? '';

      return {
        path,
        status: kinds.get(path) ?? 'modified',
        additions: add === '-' ? 0 : Number(add),
        deletions: del === '-' ? 0 : Number(del),
        patch: patch.length > MAX_PATCH_CHARS ? '' : patch,
      };
    });
}

// `git diff`'s output, one patch per file: from its first @@ on.
export function splitPatch(diff: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const chunk of diff.split(/^diff --git /m).slice(1)) {
    const header = chunk.slice(0, chunk.indexOf('\n'));
    const plus = chunk.match(/^\+\+\+ b\/(.+)$/m)?.[1];
    const minus = chunk.match(/^--- a\/(.+)$/m)?.[1];
    const path = plus ?? minus ?? header.split(' b/').pop() ?? '';
    const at = chunk.indexOf('\n@@');
    out.set(path, at === -1 ? '' : chunk.slice(at + 1).replace(/\n$/, ''));
  }

  return out;
}

// Back to the PR's head: the files the session's agent wrote, as the head
// has them. What the dev server made stays.
export async function discard(c: LiveCheckout, base: string, paths: string[]): Promise<void> {
  await git(c, ['reset', '--quiet', base]);
  await restore(c, (await git(c, ['rev-parse', `${base}^{tree}`])).trim(), paths);
}

// Everything the checkout has that isn't the PR's head, back to it: what a
// session that didn't end left behind, before a new one starts. Ignored
// files (node_modules, the app's build) stay.
export async function reset(c: LiveCheckout, base: string): Promise<void> {
  await git(c, ['reset', '--quiet', '--hard', base]);
  await git(c, ['clean', '-q', '-fd']);
}

export class FinishRefused extends Error {}

export interface FinishOptions {
  base: string;
  // What goes in the commit: the files the session's agent wrote.
  paths: string[];
  // The PR's head now, if it moved during the session.
  head: string;
  headRef: string;
  message: string;
  amend: boolean;
}

// The one commit of the session, on the PR. A new commit goes on top of
// the PR's head — the one it has now, if someone pushed during the session:
// then the session's changes are rebased onto it, and if they clash the
// session says so and nothing is pushed. An amend rewrites the head the
// session started from, and only that one. Returns the commit pushed.
export async function finish(c: LiveCheckout, opts: FinishOptions): Promise<string> {
  const moved = opts.head !== opts.base;
  if (opts.amend && moved) throw new FinishRefused('el pull request tiene un commit nuevo desde que empezó la sesión: solo se puede hacer un commit nuevo');

  await git(c, ['add', '-A', '--', ...opts.paths]);
  const message = ['-m', opts.message];
  await git(c, opts.amend ? ['commit', '--quiet', '--amend', ...message] : ['commit', '--quiet', ...message]);
  // Whatever fails from here on leaves the checkout as before the commit,
  // with its changes: the session goes on.
  try {
    // The new head is in the shared repo (the caller fetched it), and the
    // clone reads its objects (agentCloneAt's --shared).
    if (moved) {
      try {
        await git(c, ['rebase', '--quiet', opts.head]);
      } catch {
        await git(c, ['rebase', '--abort']).catch(() => {});
        throw new FinishRefused('los cambios de la sesión chocan con el commit nuevo del pull request: no se subió nada');
      }
    }

    const sha = await takeHead(c, opts.amend ? await parentOf(c, opts.base) : opts.head);
    const lease = `--force-with-lease=refs/heads/${opts.headRef}:${moved ? opts.head : opts.base}`;
    try {
      await rootGit(c.repo, ['push', lease, 'origin', `${sha}:refs/heads/${opts.headRef}`]);
    } catch (error) {
      const stderr = String((error as { stderr?: string }).stderr ?? error);
      if (/\[rejected\]|stale info/.test(stderr))
        throw new FinishRefused('alguien subió un commit al pull request justo ahora: no se subió nada, vuelve a intentarlo');
      throw error;
    }

    return sha;
  } catch (error) {
    await git(c, ['reset', '--quiet', '--soft', opts.base]).catch(() => {});
    await git(c, ['reset', '--quiet']).catch(() => {});
    throw error;
  }
}

// A session that closes without finishing (#752): its pending changes, the
// files its agent wrote, as one commit on top of the PR's head, pushed to a
// branch apart (forced: it's the session's own), and the checkout back to
// the head. The PR isn't touched. Returns the commit.
export async function keep(c: LiveCheckout, opts: { base: string; paths: string[]; branch: string; message: string }): Promise<string> {
  await git(c, ['add', '-A', '--', ...opts.paths]);
  await git(c, ['commit', '--quiet', '--allow-empty', '-m', opts.message]);
  try {
    const sha = await takeHead(c, opts.base);
    await rootGit(c.repo, ['push', '--force', 'origin', `${sha}:refs/heads/${opts.branch}`]);
    // Kept where root's repo reads it too, for applying it without a session.
    await rootGit(c.repo, ['update-ref', `refs/ronin/live/kept/${opts.branch}`, sha]);
    await git(c, ['reset', '--quiet', '--hard', opts.base]);

    return sha;
  } catch (error) {
    await git(c, ['reset', '--quiet', '--soft', opts.base]).catch(() => {});
    await git(c, ['reset', '--quiet']).catch(() => {});
    throw error;
  }
}

// Changes kept by an earlier session, back in the checkout on top of the
// PR's head as it is now, without a commit: a three-way merge, so what the
// PR changed since stays. Refused if they clash, with the checkout as it
// was. Returns the paths they touch.
export async function resume(c: LiveCheckout, sha: string): Promise<string[]> {
  try {
    await git(c, ['cherry-pick', '--no-commit', sha]);
  } catch {
    await git(c, ['cherry-pick', '--abort']).catch(() => {});
    await git(c, ['reset', '--quiet', '--hard', 'HEAD']).catch(() => {});
    throw new FinishRefused('los cambios guardados chocan con lo que tiene ahora el pull request: no se pudieron retomar');
  }
  await git(c, ['reset', '--quiet']);

  return (await git(c, ['diff', '--name-only', '-z', `${sha}^`, sha])).split('\0').filter(Boolean);
}

// The checkout's HEAD into the shared repo through a bundle the agent's
// user writes, as actions/executors.ts does: root only reads a file.
export async function takeHead(c: LiveCheckout, anchor: string | null): Promise<string> {
  const bundle = join(await gitDir(c), 'ronin-live.bundle');
  await git(c, ['bundle', 'create', bundle, 'HEAD', ...(anchor ? [`^${anchor}`] : [])]);
  const ref = `refs/ronin/live/${randomBytes(6).toString('hex')}`;
  try {
    await rootGit(c.repo, ['fetch', '--quiet', '--no-tags', bundle, `+HEAD:${ref}`]);

    return await rootGit(c.repo, ['rev-parse', ref]);
  } finally {
    await rootGit(c.repo, ['update-ref', '-d', ref]).catch(() => {});
    await host()
      .fs.rm(bundle, { force: true })
      .catch(() => {});
  }
}

// A commit's parent; null for the first one of the repo.
async function parentOf(c: LiveCheckout, sha: string): Promise<string | null> {
  return (await git(c, ['rev-parse', '--verify', '--quiet', `${sha}^`]).catch(() => '')).trim() || null;
}

// The last commit's message, for an amend that starts from it.
export async function headMessage(c: LiveCheckout): Promise<{ subject: string; author: string }> {
  const out = (await git(c, ['log', '-1', '--format=%s%x00%an'])).trim();
  const [subject, author] = out.split('\0');

  return { subject: subject ?? '', author: author ?? '' };
}

// The tree of the checkout's HEAD: what snapshot() gives with nothing pending.
export async function headTree(c: LiveCheckout): Promise<string> {
  return (await git(c, ['rev-parse', 'HEAD^{tree}'])).trim();
}

export async function headSha(c: LiveCheckout): Promise<string> {
  return (await git(c, ['rev-parse', 'HEAD'])).trim();
}
