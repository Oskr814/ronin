import { log } from '../logger.js';
import { getDb } from '../db/db.js';
import { loadRepos } from '../config/repos.js';
import { withActiveRepo, type RepoEntry } from '../agents/repo-context.js';

// What every worker's entry point shares (launchWorker starts them): the
// request is its one JSON argument, and a failure is logged and ends the
// process with code 1.

export function workerRequest<R>(): R {
  return JSON.parse(process.argv[2] ?? '{}') as R;
}

// Runs the worker's main. `failed`: the log line's subject ('preview-worker',
// `meeting-worker R-${n}`); `onFailure`: what else the worker does then, like
// noting it on the meeting. Its own failure is left out of the way.
export function runWorker(failed: string, main: () => Promise<void>, onFailure?: (error: unknown) => Promise<unknown>): void {
  freshGithubToken()
    .then(main)
    .catch(async (error) => {
      log.error(`${failed} falló`, error);
      if (onFailure) await onFailure(error).catch(() => {});
      process.exitCode = 1;
    });
}

// The GitHub token of the code connection, as the processes that start
// workers keep it: with ronin's GitHub App (#610), an installation token
// that runs out in an hour, so a worker that goes on for longer (an
// exploration, a meeting) mints it again as they do. Without a database,
// the one it was started with.
async function freshGithubToken(): Promise<void> {
  const db = getDb();
  if (!db) return;
  const { refreshGithubToken, watchGithubToken } = await import('../integrations/registry/boot.js');
  await refreshGithubToken(db).catch((error) => log.error('integraciones: no se pudo leer el token de la conexión de código', error));
  watchGithubToken(db);
}

// Runs fn with a product repo of repos.json as the active repo.
export async function withProductRepo<T>(repo: string, fn: (entry: RepoEntry) => Promise<T>): Promise<T> {
  const entry = (await loadRepos()).find((r) => r.productRepo === repo);
  if (!entry) throw new Error(`${repo} no está en repos.json`);
  return withActiveRepo(entry, () => fn(entry));
}
