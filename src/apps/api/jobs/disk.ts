import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { pruneSnapshots } from '@domains/runtime/app.js';

// What ronin leaves on disk and nothing else takes away (#730): the images
// its stacks build, Docker's build cache, the copies of the previews' data
// past the newest of each app (runtime/app/snapshot.ts), and the worktrees of repos it no
// longer attends. The scheduler calls this with its other pruning, every few
// hours.

// The images of runServices (runtime/services.ts): one project per run,
// never reused. Their `compose down` takes them away; these are the ones a
// run that died before it left behind.
const ONE_OFF_IMAGE = /^ronin-svc-[0-9a-f]+-/;

// Only on ronin's own Docker (the dind of compose.yml, reached through
// DOCKER_HOST): on a machine's Docker, the images and the cache aren't
// ronin's to clear.
export async function pruneDocker(opts: { dockerHost?: string; cacheGb?: number } = {}): Promise<string[]> {
  const dockerHost = opts.dockerHost ?? process.env.DOCKER_HOST;
  const cacheGb = opts.cacheGb ?? config.dockerBuildCacheGb;
  if (!dockerHost) return [];

  const done: string[] = [];
  const { stdout } = await host().exec('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}']);
  const leftovers = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((ref) => ONE_OFF_IMAGE.test(ref));
  let removed = 0;
  for (const ref of leftovers) {
    // Without -f: one a container still uses is refused, and stays.
    const gone = await host()
      .exec('docker', ['rmi', ref])
      .then(
        () => true,
        () => false,
      );
    if (gone) removed++;
  }

  if (removed) done.push(`${removed} imagen(es) de servicios de corridas`);

  const dangling = await host().exec('docker', ['image', 'prune', '-f']);
  const freed = reclaimed(dangling.stdout);
  if (freed) done.push(`imágenes sin etiqueta (${freed})`);

  const copies = await pruneSnapshots().catch((error) => {
    log.error('limpieza: no se pudieron borrar las copias viejas de datos de previews', error);
    return 0;
  });
  if (copies) done.push(`${copies} copia(s) viejas de datos de previews`);

  const cache = await host().exec('docker', ['builder', 'prune', '-f', '--max-used-space', `${cacheGb}gb`]);
  const trimmed = reclaimed(cache.stdout);
  if (trimmed) done.push(`caché de builds hasta ${cacheGb} GB (${trimmed})`);

  return done;
}

// "Total reclaimed space: 1.2GB" (image prune) or "Total: 1.2GB" (builder
// prune); nothing when it freed nothing.
export function reclaimed(stdout: string): string | null {
  const match = /Total(?: reclaimed space)?:\s*(\S+)/.exec(stdout);
  if (!match || /^0(\.0+)?B$/.test(match[1])) return null;

  return match[1];
}

// Each repo lives in <RONIN_REPOS_DIR>/<owner>/<name>/: the clone in repo/,
// its worktrees in ronin-worktrees/ next to it. When a repo leaves
// repos.json, the clone stays (it's cheap to keep, and dear to clone again)
// but its worktrees are of no use to anyone: they go. Not when
// WORKTREE_BASE_PATH puts the worktrees somewhere else.
export async function pruneOrphanWorktrees(entries: RepoEntry[], reposDir = process.env.RONIN_REPOS_DIR): Promise<string[]> {
  if (!reposDir || process.env.WORKTREE_BASE_PATH) return [];

  const attended = new Set(entries.map((entry) => entry.productRepoPath.replace(/\/+$/, '')));
  const removed: string[] = [];
  for (const owner of await dirs(reposDir)) {
    for (const name of await dirs(join(reposDir, owner))) {
      const dir = join(reposDir, owner, name);
      const worktrees = join(dir, 'ronin-worktrees');
      if (attended.has(join(dir, 'repo')) || !(await host().fs.exists(worktrees))) continue;

      await host().fs.rm(worktrees, { recursive: true, force: true });
      await host()
        .exec('git', ['worktree', 'prune'], { cwd: join(dir, 'repo') })
        .catch((error) => log.error(`limpieza: no se pudo podar los worktrees de ${owner}/${name}`, error));
      removed.push(`${owner}/${name}`);
    }
  }

  return removed;
}

async function dirs(path: string): Promise<string[]> {
  const entries = await host()
    .fs.readdir(path, { withFileTypes: true })
    .catch(() => []);

  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}
