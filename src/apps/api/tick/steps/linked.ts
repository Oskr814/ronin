import { getDb } from '@platform/db/db.js';
import { getPullRequestStatus } from '@platform/github/github.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { linkedPrEnded, openLinkedPrs } from '@domains/model/linked-changes.js';
import { dispatchOutbox } from '@domains/model/outbox/outbox.js';

// The pull requests linked by hand to an issue (#945): ronin didn't open
// them, so nothing else follows them. Merged as the last one open of its
// issue (#956), the issue goes one status forward in its tracker; closed
// without merging, it only stays closed. One read per open linked pull request.
export async function followLinkedPrs(): Promise<void> {
  const db = getDb();
  const repo = activeRepo().productRepo;

  for (const linked of await openLinkedPrs(db, repo)) {
    const pr = await getPullRequestStatus(linked.pr).catch((error) => {
      log.info(`pull request #${linked.pr} vinculado: no se pudo leer su estado (${(error as Error).message.split('\n')[0]})`);
      return null;
    });
    if (!pr || pr.state === 'OPEN') continue;

    const merged = pr.state === 'MERGED';
    const work = await linkedPrEnded(db, repo, linked, merged);
    log.info(`pull request #${linked.pr} vinculado: ${merged ? 'se mergeó' : 'se cerró sin mergear'}${work ? '; su issue avanza en el tracker' : ''}`);
    if (!work) continue;

    await dispatchOutbox(db, { registry: connectionRegistry(), concerns: { type: 'work', id: work } }).catch((error) =>
      log.error(`pull request #${linked.pr} vinculado: el avance del issue sale en la próxima pasada del outbox`, error),
    );
  }
}
