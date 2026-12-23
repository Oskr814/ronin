import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ChangeText, ChangeTexts } from '@platform/integrations/contract/code-content.js';
import { refKey } from '../keys.js';
import { LinkError, linkPr } from '../linked-changes.js';
import { claimsOf, matcherOf, ownerOf, strong } from './match.js';
import { followScope, linkedOf, markUnsure, takenPrs } from './save.js';

// The pull requests opened after an import (#1292): one that names an issue
// imported with them, and that nobody delegated, is linked to it with the
// import's rules. A tick's, which the periodic queries ask for as soon as the
// repository's list changes (#1293).

// GitHub's clock and ours aren't the same.
const OVERLAP_MS = 60_000;
// Who linked them.
const RONIN = 'ronin';

interface Followed {
  id: string;
  key: string;
  // Null: ronin's, or imported without its pull requests. It only counts to tell whose one is.
  since: Date | null;
  connectionId: string;
  externalId: string;
}

export interface FollowOptions {
  repo: string;
  codeConnectionId: string;
  read: (since: Date) => Promise<ChangeTexts>;
}

// Returns how many it linked.
export async function followImported(db: Db, { repo, codeConnectionId, read }: FollowOptions): Promise<number> {
  const works = await worksOf(db, repo);
  const sinces = works.flatMap((w) => (w.since ? [w.since.getTime()] : []));
  if (!sinces.length) return 0;

  const scope = followScope(repo);
  const saved = await db
    .selectFrom('sync_cursors')
    .select('cursor')
    .where('connection_id', '=', codeConnectionId)
    .where('scope', '=', scope)
    .executeTakeFirst();
  const from = Math.max(Math.min(...sinces), saved?.cursor ? Date.parse(saved.cursor) : 0) - OVERLAP_MS;
  const { changes } = await read(new Date(from));
  if (!changes.length) return 0;

  const taken = await takenPrs(
    db,
    changes.map((c) => refKey(repo, c.number)),
  );
  const matchers = works.map((w) => matcherOf(w.key, repo));
  let linked = 0;
  // The oldest first: the newest says up to where it was read.
  for (const change of [...changes].reverse()) {
    if (!taken.has(refKey(repo, change.number))) linked += await placeChange(db, repo, change, works, matchers);
  }

  const cursor = new Date(Math.max(...changes.map((c) => c.updatedAt.getTime()))).toISOString();
  await db
    .insertInto('sync_cursors')
    .values({ connection_id: codeConnectionId, scope, cursor })
    .onConflict((oc) => oc.columns(['connection_id', 'scope']).doUpdateSet({ cursor, updated_at: new Date().toISOString() }))
    .execute();

  return linked;
}

async function placeChange(db: Db, repo: string, change: ChangeText, works: Followed[], matchers: Array<ReturnType<typeof matcherOf>>): Promise<number> {
  // Only a new one: what was there when it was imported, the person already saw.
  const follows = (key: string) => works.find((w) => w.key === key && w.since !== null && change.createdAt > w.since);
  const claims = claimsOf(change, matchers);
  const owner = ownerOf(claims);
  if (owner === null) return 0;

  if (owner === 'several') {
    const issues = claims.filter(strong).map((c) => c.key);
    for (const work of issues.flatMap((key) => follows(key) ?? [])) {
      await markUnsure(db, work.id, [{ ...linkedOf(change), repo, issues }]);
      log.info(`importación: #${change.number} de ${repo} nombra a ${issues.join(', ')}; ${work.key} espera a que alguien diga de cuál es`);
    }
    return 0;
  }

  const work = follows(owner.key);
  if (!work) return 0;
  try {
    // As open: merged meanwhile, the step that follows the linked ones ends it, and its issue moves on.
    await linkPr(db, repo, { connectionId: work.connectionId, kind: 'work', id: work.externalId }, { ...linkedOf(change), state: 'open' }, RONIN);
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
    log.info(`importación: #${change.number} de ${repo} no se vinculó a ${work.key}: ${error.message}`);
    return 0;
  }
  log.info(`importación: #${change.number} de ${repo} se vinculó a ${work.key}`);

  return 1;
}

// The repo's works, with since when the ones to follow were imported.
async function worksOf(db: Db, repo: string): Promise<Followed[]> {
  const rows = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('external_refs as ref', (join) => join.onRef('ref.entity_id', '=', 'works.id').on('ref.entity_type', '=', 'work').on('ref.kind', '=', 'work'))
    .select(['works.id', 'works.key', 'works.state', 'ref.connection_id', 'ref.external_id', sql<string | null>`works.options->>'followPrs'`.as('since')])
    .where('projects.repo', '=', repo)
    .where('works.key', 'is not', null)
    .execute();

  return rows.map((r) => ({
    id: r.id,
    key: r.key!,
    since: r.state === 'new' && r.since ? new Date(r.since) : null,
    connectionId: r.connection_id,
    externalId: r.external_id,
  }));
}
