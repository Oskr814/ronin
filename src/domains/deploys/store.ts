import type { Selectable } from 'kysely';
import { onStore } from '@platform/store/backend.js';
import type { DeploysTable } from '@platform/db/schema.js';
import type { DeployRecord } from './types.js';

// The deploys ronin published (#158): GitHub has the releases, but only this
// says what each one carried (which PRs, which portal requests), who
// published it and how its workflow ended. The only copy, like the portal's.
//
// In Postgres (#235, stage 2: table deploys).

export const FOUND_BY = 'GitHub';

const fromRow = (r: Selectable<DeploysTable>): DeployRecord => ({
  repo: r.repo,
  tag: r.tag,
  prerelease: r.prerelease,
  mode: r.mode as DeployRecord['mode'],
  base: r.base,
  sha: r.sha,
  url: r.url,
  changes: r.changes as DeployRecord['changes'],
  pedidos: r.pedidos,
  by: r.by,
  at: r.at.toISOString(),
  state: r.state as DeployRecord['state'],
  ...(r.runs ? { runs: r.runs as DeployRecord['runs'] } : {}),
  ...(r.ended_at ? { endedAt: r.ended_at.toISOString() } : {}),
  ...(r.release_error ? { releaseError: r.release_error } : {}),
  ...(r.notified_at ? { notifiedAt: r.notified_at.toISOString() } : {}),
});

const toRow = (d: DeployRecord) => ({
  repo: d.repo,
  tag: d.tag,
  prerelease: d.prerelease,
  mode: d.mode,
  base: d.base,
  sha: d.sha,
  url: d.url,
  changes: JSON.stringify(d.changes),
  pedidos: d.pedidos,
  by: d.by,
  at: d.at,
  state: d.state,
  runs: d.runs ? JSON.stringify(d.runs) : null,
  ended_at: d.endedAt ?? null,
  release_error: d.releaseError ?? null,
  notified_at: d.notifiedAt ?? null,
});

// Newest first.
export function listDeploys(repo?: string): Promise<DeployRecord[]> {
  return onStore(async (db) => {
    let query = db.selectFrom('deploys').selectAll().orderBy('at', 'desc');
    if (repo) query = query.where('repo', '=', repo);
    return (await query.execute()).map(fromRow);
  });
}

export function addDeploy(record: DeployRecord): Promise<void> {
  return onStore(async (db) => {
    await db.insertInto('deploys').values(toRow(record)).execute();
  });
}

// Changes one through `fn`, taking turns with anyone else changing it (the
// tick and the dashboard both follow a running deploy).
export function updateDeploy(repo: string, tag: string, fn: (record: DeployRecord) => void): Promise<DeployRecord | undefined> {
  return onStore((db) =>
    db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('deploys').selectAll().where('repo', '=', repo).where('tag', '=', tag).forUpdate().executeTakeFirst();
      if (!row) return undefined;
      const record = fromRow(row);
      fn(record);
      const { repo: _r, tag: _t, ...rest } = toRow(record);
      await trx.updateTable('deploys').set(rest).where('repo', '=', repo).where('tag', '=', tag).execute();
      return record;
    }),
  );
}

export async function getDeploy(repo: string, tag: string): Promise<DeployRecord | undefined> {
  return (await listDeploys(repo)).find((d) => d.tag === tag);
}

// Whoever sets notifiedAt sends the emails (#462): the follower, the tick
// and the update's writer may all see it ready at once.
export async function claimNotice(record: Pick<DeployRecord, 'repo' | 'tag'>): Promise<boolean> {
  let claimed = false;
  await updateDeploy(record.repo, record.tag, (r) => {
    if (r.notifiedAt) return;
    r.notifiedAt = new Date().toISOString();
    claimed = true;
  });
  return claimed;
}
