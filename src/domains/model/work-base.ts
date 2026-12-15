import { sql } from 'kysely';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import type { Querier } from '@domains/model/work/types.js';
import type { WorkTarget } from './types.js';
import { lookupWork } from './writes-rows.js';

// The branch a work starts from when it isn't the repo's main one (#1040):
// chosen when it's delegated, the branch of another change still in review
// or any other branch of the repository. Kept in the work's options
// (`base`) until that branch reaches the main one; then its change moves to
// the main branch and is rebased (develop/base-landing.ts), and the option goes.
export interface WorkBase {
  branch: string;
  // Where the work's branch left the base, as last seen while the base was
  // there: what the rebase cuts at once it lands, so the base's own commits
  // don't come again (a squash merge leaves them out of the main branch).
  fork?: string;
}

export function workBaseOf(options: unknown): WorkBase | null {
  const base = (options as { base?: unknown } | null)?.base;
  if (!base || typeof base !== 'object') return null;

  const { branch, fork } = base as { branch?: unknown; fork?: unknown };
  if (typeof branch !== 'string' || !branch) return null;

  return { branch, ...(typeof fork === 'string' && fork ? { fork } : {}) };
}

// In the work's options, or out of them with null.
export async function writeWorkBase(db: Querier, workId: string, base: WorkBase | null): Promise<void> {
  const options = base ? sql<string>`options || ${JSON.stringify({ base })}::jsonb` : sql<string>`options - 'base'`;

  await db.updateTable('works').set({ options }).where('id', '=', workId).execute();
}

// The work's base in the active repo, or null when it starts from the main branch.
export async function workBase(target: WorkTarget): Promise<WorkBase | null> {
  const db = getDb();
  const work = await lookupWork(db, activeRepo().productRepo, target);
  if (!work) return null;

  const row = await db.selectFrom('works').select('options').where('id', '=', work.id).executeTakeFirst();

  return workBaseOf(row?.options);
}

export async function setWorkBase(target: WorkTarget, base: WorkBase | null): Promise<void> {
  const db = getDb();
  const work = await lookupWork(db, activeRepo().productRepo, target);
  if (!work) return;

  await writeWorkBase(db, work.id, base);
}
