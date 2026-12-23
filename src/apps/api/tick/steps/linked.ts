import { getDb } from '@platform/db/db.js';
import { readPrStatus } from '@domains/model/repo-code.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { followImported } from '@domains/model/imports/follow.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { linkedPrEnded, linkedPrMoved, linkedPrShown, openLinkedPrs } from '@domains/model/linked-changes.js';
import { publishQuietly } from '@platform/events/bus.js';
import { dispatchOutbox } from '@domains/model/outbox/outbox.js';

// How many changed pull requests a pass reads at most.
const NEW_PRS = 500;

// The new pull requests of the issues imported with theirs (#1292), linked
// before the linked ones are followed. A failure waits for the next tick.
export async function linkImportedPrs(): Promise<void> {
  const repo = activeRepo().productRepo;

  try {
    const { code, project, connectionId } = await codeOf(repo);
    await followImported(getDb(), { repo, codeConnectionId: connectionId, read: (since) => code.changeTexts(project, { first: NEW_PRS, since }) });
  } catch (error) {
    log.error(`importación: no se pudo ver si hay pull requests nuevos de los issues importados en ${repo}`, error);
  }
}

// The pull requests linked by hand to an issue (#945): ronin didn't open
// them, so nothing else follows them. Merged as the last one open of its
// issue (#956), the issue goes one status forward in its tracker; closed
// without merging, it only stays closed. Open, its head is followed (#955):
// commits pushed outside ronin (from the person's own machine) move it, and
// the dashboard reads its files and commits again, as after a webhook. One
// read per open linked pull request, the one that already told its state.
export async function followLinkedPrs(): Promise<void> {
  const db = getDb();
  const repo = activeRepo().productRepo;

  for (const linked of await openLinkedPrs(db, repo)) {
    const pr = await readPrStatus(linked.pr).catch((error) => {
      log.info(`pull request #${linked.pr} vinculado: no se pudo leer su estado (${(error as Error).message.split('\n')[0]})`);
      return null;
    });
    if (!pr) continue;
    await linkedPrShown(db, linked.changeId, pr);

    if (pr.state === 'OPEN') {
      if (pr.headRefOid && pr.headRefOid !== linked.headSha && (await linkedPrMoved(db, linked.changeId, pr.headRefOid))) {
        log.info(`pull request #${linked.pr} vinculado: tiene commits nuevos (${pr.headRefOid.slice(0, 7)})`);
        publishQuietly(db, { type: 'github', repo, numbers: [linked.pr] });
      }
      continue;
    }

    const merged = pr.state === 'MERGED';
    const work = await linkedPrEnded(db, repo, linked, merged);
    log.info(`pull request #${linked.pr} vinculado: ${merged ? 'se mergeó' : 'se cerró sin mergear'}${work ? '; su issue avanza en el tracker' : ''}`);
    if (!work) continue;

    await dispatchOutbox(db, { registry: connectionRegistry(), concerns: { type: 'work', id: work } }).catch((error) =>
      log.error(`pull request #${linked.pr} vinculado: el avance del issue sale en la próxima pasada del outbox`, error),
    );
  }
}
