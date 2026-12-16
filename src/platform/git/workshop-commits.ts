import { host } from '@platform/host/host.js';
import { asAgent } from '@platform/agents/agent-user.js';
import { headSha, MAX_PATCH_CHARS, restore, splitPatch, takeHead, type LiveCheckout } from './live-checkout.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';

// The commits of changes asked of a PR's companion (#898, part 6), in the
// PR's workshop: one per change, made by the clone's own user with the
// files the agent wrote, and none pushed until someone sends them. Sending
// pushes them as they are, as one commit on top of the PR's head as it is
// then, or folded into one of the PR's commits (#1028); discarding takes the
// clone back to where they started; keeping them apart pushes them to a
// branch of their own, and bringing them back takes them from there.

export class SendRefused extends Error {}

// A commit the repository's hooks refused (lint-staged, a rule on branch
// names): what they printed, for the agent to fix what they found.
export class CommitRefused extends Error {
  constructor(readonly output: string) {
    super(`el hook del repositorio rechazó el commit: ${hookSummary(output)}`);
  }
}

const OUTPUT_MAX = 6_000;

// The line that says why: the first that reads as an error, or else the
// last one, without the hook manager's own closing line.
export function hookSummary(output: string): string {
  const lines = output
    .split('\n')
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trim())
    .filter((l) => l && !/^husky - /.test(l));
  const why = lines.find((l) => /\berror\b|✖|refus|rechaz/i.test(l)) ?? lines[lines.length - 1] ?? 'sin salida';

  return why.slice(0, 200);
}

// What a failed command printed, its end kept when it's long.
function printed(error: unknown): string {
  const e = error as { stdout?: unknown; stderr?: unknown; message?: string };
  const out =
    [e.stdout, e.stderr]
      .map((s) => (s ? String(s) : ''))
      .filter(Boolean)
      .join('\n')
      .trim() ||
    (e.message ?? '');

  return out.length <= OUTPUT_MAX ? out : `…${out.slice(-OUTPUT_MAX)}`;
}

async function git(c: LiveCheckout, args: string[]): Promise<string> {
  const opts = { cwd: c.dir, maxBuffer: 64 * 1024 * 1024 };
  const { stdout } = await host().exec('git', args, c.user ? asAgent(c.user, opts) : opts);

  return stdout;
}

const rootGit = async (repo: string, args: string[]) => (await host().exec('git', args, { cwd: repo })).stdout.trim();

// Which of `paths` differ from HEAD now: what a change left to commit, and
// whether its index already has it as it goes (a file deleted with `git rm`,
// which `git add` no longer finds).
async function dirty(c: LiveCheckout, paths: string[]): Promise<{ path: string; staged: boolean }[]> {
  if (!paths.length) return [];

  const out = await git(c, ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths]);

  return out
    .split('\0')
    .filter((entry) => entry.length > 3)
    .map((entry) => ({ path: entry.slice(3), staged: entry.startsWith('D ') }));
}

// A commit in the workshop, on a branch named as the PR's: the workshop
// sits detached on the PR's head, and a repo's own hooks may refuse a
// commit without a branch (a husky rule on branch names, for one). The
// branch is the clone's own and only lasts the commit: the clone goes back
// to detached, and what reaches GitHub is still pushed by SHA.
async function commitOnBranch(c: LiveCheckout, branch: string, args: string[]): Promise<void> {
  const attached = await git(c, ['symbolic-ref', '--quiet', 'HEAD']).then(
    () => true,
    () => false,
  );
  if (!attached) await git(c, ['checkout', '--quiet', '-B', branch]);

  try {
    await git(c, ['commit', '--quiet', ...args]).catch((error) => {
      throw new CommitRefused(printed(error));
    });
  } finally {
    if (!attached) await git(c, ['checkout', '--quiet', '--detach']);
  }
}

// The files the agent wrote, as one commit on `branch` (the PR's); null when
// they're as HEAD has them. A commit the repo's hooks refuse (CommitRefused)
// leaves them out of the index, as they were: the next change commits only
// its own.
export async function commitChange(
  c: LiveCheckout,
  opts: { paths: string[]; subject: string; body: string; branch: string },
): Promise<{ sha: string; files: string[] } | null> {
  const changed = await dirty(c, opts.paths);
  if (!changed.length) return null;

  const files = changed.map((f) => f.path);
  const toAdd = changed.filter((f) => !f.staged).map((f) => f.path);
  if (toAdd.length) await git(c, ['add', '-A', '--', ...toAdd]);
  try {
    await commitOnBranch(c, opts.branch, ['-m', opts.subject, ...(opts.body ? ['-m', opts.body] : [])]);
  } catch (error) {
    await git(c, ['reset', '--quiet', '--', ...files]).catch(() => {});
    throw error;
  }

  return { sha: await headSha(c), files };
}

// What a change that didn't end left in the files it wrote, as HEAD has them,
// and out of the index: a file deleted with `git rm` is staged as deleted,
// and the next change's commit would take it.
export async function dropEdits(c: LiveCheckout, paths: string[]): Promise<void> {
  if (!paths.length) return;

  await restore(c, (await git(c, ['rev-parse', 'HEAD^{tree}'])).trim(), paths);
  await git(c, ['reset', '--quiet', '--', ...paths]);
}

// The last commit gone, its files as they were before it. Only that one:
// refused if HEAD isn't `sha`.
export async function undoCommit(c: LiveCheckout, sha: string): Promise<void> {
  if ((await headSha(c)) !== sha) throw new SendRefused('ese cambio ya no es el último: solo se deshace el último');

  await git(c, ['reset', '--quiet', '--hard', `${sha}^`]);
}

// Back to `base`: every change's commit gone. What git ignores, and what
// the app's dev server made, stays.
export async function discardCommits(c: LiveCheckout, base: string): Promise<void> {
  await git(c, ['reset', '--quiet', '--hard', base]);
}

export interface SendOptions {
  // Where the changes started, and the PR's head now (fetched into the shared repo).
  base: string;
  head: string;
  headRef: string;
  // One commit with this message, or the changes' commits as they are.
  squash: { message: string } | null;
  // Folded into this commit of the PR instead (a fixup and a rebase from it):
  // the branch's history from it on is rewritten.
  into?: string | null;
}

// The changes on the PR: rebased onto its head if someone pushed since they
// started (refused, with nothing pushed, if they clash), then pushed with a
// lease. Whatever fails leaves the clone with its commits as they were.
// Returns the PR's new head.
export async function sendCommits(c: LiveCheckout, opts: SendOptions): Promise<string> {
  const before = await headSha(c);
  try {
    if (opts.into) {
      await git(c, ['reset', '--quiet', '--soft', opts.base]);
      await commitOnBranch(c, opts.headRef, [`--fixup=${opts.into}`]);
    } else if (opts.squash) {
      await git(c, ['reset', '--quiet', '--soft', opts.base]);
      await commitOnBranch(c, opts.headRef, ['-m', opts.squash.message]);
    }
    if (opts.head !== opts.base) {
      try {
        await git(c, ['rebase', '--quiet', opts.head]);
      } catch {
        await git(c, ['rebase', '--abort']).catch(() => {});
        throw new SendRefused('los cambios chocan con un commit nuevo del pull request: no se subió nada');
      }
    }
    if (opts.into) await foldInto(c, opts.into, opts.head);

    const sha = await takeHead(c, opts.head);
    try {
      await rootGit(c.repo, ['push', `--force-with-lease=refs/heads/${opts.headRef}:${opts.head}`, 'origin', `${sha}:refs/heads/${opts.headRef}`]);
    } catch (error) {
      const stderr = String((error as { stderr?: string }).stderr ?? error);
      if (/\[rejected\]|stale info/.test(stderr))
        throw new SendRefused('alguien subió un commit al pull request justo ahora: no se subió nada, vuelve a intentarlo');
      throw error;
    }

    return sha;
  } catch (error) {
    await git(c, ['reset', '--quiet', '--hard', before]).catch(() => {});
    throw error;
  }
}

// The fixup on top folded into `into`, which has to be one of the head's
// commits: a rebase from its parent (or from the root), keeping merges.
async function foldInto(c: LiveCheckout, into: string, head: string): Promise<void> {
  const inHead = await git(c, ['merge-base', '--is-ancestor', into, head]).then(
    () => true,
    () => false,
  );
  if (!inHead) throw new SendRefused('ese commit ya no está en el pull request: no se subió nada');

  const parent = await git(c, ['rev-parse', '--verify', '--quiet', `${into}^`]).then(
    (out) => out.trim(),
    () => null,
  );
  try {
    await git(c, ['-c', 'sequence.editor=true', 'rebase', '--quiet', '--interactive', '--autosquash', '--rebase-merges', ...(parent ? [parent] : ['--root'])]);
  } catch {
    await git(c, ['rebase', '--abort']).catch(() => {});
    throw new SendRefused('al meter los cambios en ese commit, chocan con los que vienen después: no se subió nada');
  }
}

// The changes on a branch of their own (forced: it's theirs), and the clone
// back to `base`. The PR isn't touched. Returns the branch's commit.
export async function keepCommits(c: LiveCheckout, opts: { base: string; branch: string }): Promise<string> {
  const sha = await takeHead(c, opts.base);
  await rootGit(c.repo, ['push', '--force', 'origin', `${sha}:refs/heads/${opts.branch}`]);
  await discardCommits(c, opts.base);

  return sha;
}

// The kept changes back in the clone (#1028), on top of the branch as origin
// has it now: `shas`, the commits on `kept`, picked in order. Refused, with
// the clone back on the branch, if they clash. Returns their new commits,
// in the same order, and where they start.
export async function bringCommits(c: LiveCheckout, opts: { branch: string; kept: string; shas: string[] }): Promise<{ base: string; shas: string[] }> {
  await rootGit(c.repo, [
    'fetch',
    '--quiet',
    '--no-tags',
    'origin',
    `+refs/heads/${opts.branch}:refs/remotes/origin/${opts.branch}`,
    `+refs/heads/${opts.kept}:refs/remotes/origin/${opts.kept}`,
  ]);
  await git(c, [
    'fetch',
    '--quiet',
    '--no-tags',
    c.repo,
    `+refs/remotes/origin/${opts.branch}:refs/remotes/origin/${opts.branch}`,
    `+refs/remotes/origin/${opts.kept}:refs/remotes/origin/${opts.kept}`,
  ]);
  await git(c, ['checkout', '--quiet', '--force', '--detach', `refs/remotes/origin/${opts.branch}`]);
  const base = await headSha(c);
  const shas: string[] = [];
  try {
    for (const sha of opts.shas) {
      await git(c, ['cherry-pick', '--allow-empty', sha]);
      shas.push(await headSha(c));
    }
  } catch {
    await git(c, ['cherry-pick', '--abort']).catch(() => {});
    await discardCommits(c, base);
    throw new SendRefused(`los cambios chocan con lo nuevo del pull request: siguen en la rama ${opts.kept}`);
  }

  return { base, shas };
}

// A branch of kept changes gone from origin; nothing if it already was.
export async function dropBranch(repo: string, branch: string): Promise<void> {
  try {
    await rootGit(repo, ['push', '--quiet', 'origin', '--delete', branch]);
  } catch (error) {
    if (!/remote ref does not exist|unable to delete/.test(String((error as { stderr?: string }).stderr ?? error))) throw error;
  }
}

// What the commits between `from` and `to` changed, file by file, read from
// the clone without touching it (#946): Archivos shows the changes not sent
// yet. As root, which doesn't own the clone of an agent's user.
export async function workshopDiff(dir: string, from: string, to: string): Promise<ChangedFile[]> {
  const diff = async (args: string[]) =>
    (await host().exec('git', ['-c', `safe.directory=${dir}`, 'diff', ...args, '--no-renames', from, to], { cwd: dir, maxBuffer: 64 * 1024 * 1024 })).stdout;
  const [numstat, status, full] = await Promise.all([diff(['--numstat', '-z']), diff(['--name-status', '-z']), diff(['--no-color'])]);
  const patches = splitPatch(full);

  const kinds = new Map<string, ChangedFile['status']>();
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
        ...(patch && patch.length <= MAX_PATCH_CHARS ? { patch } : {}),
      };
    });
}
