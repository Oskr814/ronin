import { host } from '@platform/host/host.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getPrHead } from '@platform/github/github.js';
import { withProductRepo } from '@platform/workers/run.js';
import type { LiveSession } from './store.js';

// What a live session kept on its branch apart when it closed without
// finishing (#752), decided from the dashboard without a session: applied to
// the PR as one commit, or thrown away. In the shared repo, root's, as the
// API reads it. Taking it up again in a new session is the session's.

export class KeptRefused extends Error {}

const git = async (args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();

// Its changes on the PR, with `message`, if the PR is still where they
// started from; otherwise they're for a new session, which merges them.
export async function applyKept(session: LiveSession, message: string): Promise<string> {
  const kept = session.leftover!;
  return withProductRepo(session.repo, async () => {
    const pr = await getPrHead(session.prNumber);
    if (pr.state !== 'OPEN') throw new KeptRefused('el pull request ya no está abierto');
    await git(['fetch', '--quiet', 'origin', `+refs/heads/${kept.branch}:refs/ronin/live/kept/${kept.branch}`]).catch(() => {});
    const parent = await git(['rev-parse', `${kept.sha}^`]).catch(() => '');
    if (!parent) throw new KeptRefused('los cambios guardados ya no están en el repositorio');
    if (parent !== pr.headRefOid)
      throw new KeptRefused('el pull request tiene commits nuevos desde que se guardaron: retómalos en una sesión, que los pone encima');
    const text = message.trim() || (await git(['log', '-1', '--format=%B', kept.sha]));
    const sha = await git(['commit-tree', `${kept.sha}^{tree}`, '-p', parent, '-m', text]);
    try {
      await git(['push', `--force-with-lease=refs/heads/${pr.headRefName}:${parent}`, 'origin', `${sha}:refs/heads/${pr.headRefName}`]);
    } catch {
      throw new KeptRefused('alguien subió un commit al pull request justo ahora: no se subió nada, vuelve a intentarlo');
    }
    await git(['push', '--quiet', 'origin', `:refs/heads/${kept.branch}`]).catch(() => {});

    return sha;
  });
}

// The branch apart, gone.
export async function discardKept(session: LiveSession): Promise<void> {
  const kept = session.leftover!;
  await withProductRepo(session.repo, async () => {
    await git(['push', '--quiet', 'origin', `:refs/heads/${kept.branch}`]).catch(() => {});
    await git(['update-ref', '-d', `refs/ronin/live/kept/${kept.branch}`]).catch(() => {});
  });
}
