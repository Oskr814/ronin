import { asAgent } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import { takeHead } from '../live-edit/checkout.js';
import type { LiveCheckout } from '@domains/live-edit/types.js';

// The spec's branch on GitHub (#772): its first commit opens the pull
// request, and each answer after that pushes one more. revise-spec (Ajustar
// on the pull request) writes to the same branch from its own clone: before
// a turn the checkout takes what it pushed, and a push that finds the
// branch moved takes it and tries once more. The push goes the way an
// agent's does (live-edit's takeHead): a bundle the agent's user writes,
// fetched into the shared repo and pushed from there, leased.

export class BranchClash extends Error {}

async function git(c: LiveCheckout, args: string[]): Promise<string> {
  const opts = { cwd: c.dir, maxBuffer: 16 * 1024 * 1024 };

  return (await host().exec('git', args, c.user ? asAgent(c.user, opts) : opts)).stdout.trim();
}

const rootGit = async (repo: string, args: string[]) => (await host().exec('git', args, { cwd: repo })).stdout.trim();

// The branch's head on GitHub now; null when it isn't there yet.
export async function remoteHead(c: LiveCheckout, branch: string): Promise<string | null> {
  await rootGit(c.repo, ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]).catch(() => '');

  return (await rootGit(c.repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).catch(() => '')) || null;
}

// What someone else pushed to the branch, under what the checkout has: its
// own commits on top (rebased), and what's uncommitted kept. Refused, with
// the checkout as it was, when they clash.
export async function takeRemote(c: LiveCheckout, remote: string): Promise<void> {
  const head = await git(c, ['rev-parse', 'HEAD']);
  if (
    head === remote ||
    (await git(c, ['merge-base', '--is-ancestor', remote, 'HEAD']).then(
      () => true,
      () => false,
    ))
  )
    return;

  await git(c, ['stash', 'push', '--include-untracked', '--quiet', '-m', 'ronin-spec']);
  const stashed = (await git(c, ['stash', 'list'])).includes('ronin-spec');
  try {
    await git(c, ['rebase', '--quiet', remote]);
  } catch {
    await git(c, ['rebase', '--abort']).catch(() => {});
    if (stashed) await git(c, ['stash', 'pop', '--quiet']).catch(() => {});
    throw new BranchClash('lo que se subió al pull request choca con el borrador');
  }
  if (stashed) {
    try {
      await git(c, ['stash', 'pop', '--quiet']);
    } catch {
      await git(c, ['checkout', '--', '.']).catch(() => {});
      throw new BranchClash('lo que se subió al pull request choca con lo que ronin estaba escribiendo');
    }
  }
}

// The folder's changes as one commit, pushed to the branch: the SHA, or
// null when there was nothing to commit. `expected`: the branch's head on
// GitHub as ronin last saw it (null: it isn't there); `base`, where the
// branch started, which the shared repo has (the bundle carries only what's new).
export async function publish(
  c: LiveCheckout,
  opts: { branch: string; folder: string; message: string; expected: string | null; base: string },
): Promise<string | null> {
  await git(c, ['add', '-A', '--', opts.folder]);
  const staged = await git(c, ['diff', '--cached', '--name-only']);
  if (!staged) return null;
  await git(c, ['commit', '--quiet', '-m', opts.message]);

  let expected = opts.expected;
  for (let attempt = 0; ; attempt++) {
    const sha = await takeHead(c, expected ?? opts.base);
    try {
      await rootGit(c.repo, ['push', `--force-with-lease=refs/heads/${opts.branch}:${expected ?? ''}`, 'origin', `${sha}:refs/heads/${opts.branch}`]);
      await rootGit(c.repo, ['update-ref', `refs/remotes/origin/${opts.branch}`, sha]);

      return sha;
    } catch (error) {
      const stderr = String((error as { stderr?: string }).stderr ?? error);
      if (attempt > 0 || !/\[rejected\]|stale info/.test(stderr)) throw error;
      // Someone pushed meanwhile (Ajustar): on top of it, once more.
      expected = await remoteHead(c, opts.branch);
      if (expected) await takeRemote(c, expected);
    }
  }
}

// The branch as origin has it only when this session pushed it (its
// checkout went, the pull request is open); otherwise from the repo's base,
// even if the branch is there: an older spec of the issue (one stopped, the
// /spec from before #772) left it, and its push replaces it. Exported for
// direct unit testing.
export function startRef(input: { branch: string; onOrigin: boolean; published: boolean; baseRef: string }): string {
  if (input.onOrigin && input.published) return `origin/${input.branch}`;

  return input.baseRef.startsWith('origin/') ? input.baseRef : `origin/${input.baseRef}`;
}
