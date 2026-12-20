import { getDb } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { ensureCompanion } from '../companion/launch.js';
import { lastAnalyzed, requestPresentation } from './store.js';

// ronin's own PR, once its internal review is over and it waits for a
// person: its presentation is asked for right away, so whoever opens
// Archivos finds it ready. Its companion tells it from the session that
// wrote the code, and goes away soon after if nobody is looking. A head
// already presented, or being presented, isn't asked again.
export async function presentOwnPr(pr: number, headSha: string): Promise<void> {
  const db = getDb();
  const repo = activeRepo().productRepo;
  // After the first, only what each commit brought (#1149, part 4): the session updates its findings.
  const last = await lastAnalyzed(db, repo, pr);
  const since = last && last !== headSha ? last : null;
  const { existing } = await requestPresentation(db, { repo, pr, headSha, by: config.githubLogin || 'ronin', source: 'run', since });
  if (existing) return;

  await ensureCompanion(db, { repo, pr });
  log.info(`presentación de ${repo}#${pr} (${headSha.slice(0, 7)}): pedida al terminar la review interna`);
}
