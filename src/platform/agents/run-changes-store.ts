import { sql } from 'kysely';
import type { Db } from '../db/db.js';

// What the runs going on have changed so far (#1345), in the database: the
// run's process has its checkout, and the dashboard may not.

export interface RunFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  // It has changes that aren't in a commit yet.
  loose: boolean;
}

export interface RunChanges {
  // Another one each time something changed.
  version: string;
  // The commits that aren't on the repository yet.
  commits: number;
  files: RunFile[];
}

export async function putRunChanges(db: Db, runId: string, changes: RunChanges): Promise<void> {
  const row = { version: changes.version, commits: changes.commits, files: JSON.stringify(changes.files) };

  await db
    .insertInto('run_changes')
    .values({ run_id: runId, ...row })
    .onConflict((oc) => oc.column('run_id').doUpdateSet({ ...row, read_at: sql<string>`now()` }))
    .execute();
}

// Looked at again, with nothing new.
export async function sameRunChanges(db: Db, runId: string): Promise<void> {
  await db
    .updateTable('run_changes')
    .set({ read_at: sql<string>`now()` })
    .where('run_id', '=', runId)
    .execute();
}

// The run's, gone with it; and the ones a process that died left behind.
export async function dropRunChanges(db: Db, runId: string): Promise<void> {
  await db
    .deleteFrom('run_changes')
    .where(({ or, eb }) => or([eb('run_id', '=', runId), eb('read_at', '<', sql<Date>`now() - interval '1 day'`)]))
    .execute();
}

export interface ReadChanges {
  runId: string;
  version: string;
  commits: number;
  // How long ago the checkout was looked at.
  agoMs: number;
  // Null: the same ones whoever asks already has (`seen`).
  files: RunFile[] | null;
}

// The first of `runIds` that has some, without its files if they're the ones of `seen`.
export async function readRunChanges(db: Db, runIds: string[], seen?: string): Promise<ReadChanges | null> {
  if (!runIds.length) return null;

  const rows = await db
    .selectFrom('run_changes')
    .select(['run_id', 'version', 'commits', sql<number>`(extract(epoch from now() - read_at) * 1000)::int`.as('ago')])
    .where('run_id', 'in', runIds)
    .execute();
  const row = runIds.map((id) => rows.find((r) => r.run_id === id)).find(Boolean);
  if (!row) return null;

  const read = { runId: row.run_id, version: row.version, commits: row.commits, agoMs: Math.max(0, row.ago) };
  if (row.version === seen) return { ...read, files: null };

  const full = await db.selectFrom('run_changes').select(['version', 'commits', 'files']).where('run_id', '=', row.run_id).executeTakeFirst();

  return full ? { ...read, version: full.version, commits: full.commits, files: full.files } : null;
}
