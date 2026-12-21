import { getDb } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { ensureCompanion } from '../companion/launch.js';
import { requestPresentation, roninLogin } from './store.js';

// ronin's own PR, once its internal review is over and it waits for a
// person: its presentation is asked for right away, so whoever opens
// Archivos finds it ready. Its companion tells it from the session that
// wrote the code, and goes away soon after if nobody is looking. A head
// already presented, or being presented, isn't asked again.
export async function presentOwnPr(pr: number, headSha: string): Promise<void> {
  const db = getDb();
  const repo = activeRepo().productRepo;
  // Its summary only: its findings are the internal review's (#1244), on every commit it reviews.
  const { existing } = await requestPresentation(db, { repo, pr, headSha, by: roninLogin(), source: 'run' });
  if (existing) return;

  await ensureCompanion(db, { repo, pr });
  log.info(`presentación de ${repo}#${pr} (${headSha.slice(0, 7)}): pedida al terminar la review interna`);
}
