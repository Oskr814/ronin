import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { WorkTarget } from './types.js';
import { lookupWork, taskAt } from './writes-rows.js';

// A task's change that ronin publishes itself (#1220): what the run's
// git.push and pr.create left, the commit in ronin's repo and the pull
// request to open on it. The tick publishes it (apps/api/tick/steps/publish.ts),
// and until then the work waits for it: its next task, in a stack, starts
// from this branch.

export interface StagedChange {
  taskId: string;
  // The task's position, from 1.
  position: number;
  branch: string;
  base: string;
  sha: string;
  lease: string | null;
  // Null until the run asked for its pull request.
  title: string | null;
  body: string | null;
  closes: boolean;
}

async function taskIdOf(db: Db, repo: string, target: WorkTarget, index: number): Promise<string> {
  const work = await lookupWork(db, repo, target);
  const task = work ? await taskAt(db, repo, work, index) : null;
  if (!task) throw new Error(`la parte ${index + 1} no está en el modelo: no se pudo guardar lo que deja para publicar`);

  return task.id;
}

// The commit the run left, again if it pushed again: its pull request, if it asked for one, stays.
export async function stageCommit(
  db: Db,
  repo: string,
  target: WorkTarget,
  index: number,
  commit: { sha: string; branch: string; base: string; lease: string | null; closes: boolean },
): Promise<void> {
  const taskId = await taskIdOf(db, repo, target, index);
  const values = { branch: commit.branch, base: commit.base, sha: commit.sha, lease: commit.lease, closes: commit.closes };

  await db
    .insertInto('staged_changes')
    .values({ task_id: taskId, ...values })
    .onConflict((c) => c.column('task_id').doUpdateSet({ ...values, updated_at: sql`now()` }))
    .execute();
}

// Its pull request: false while there's no commit to open it on.
export async function stageChange(db: Db, repo: string, target: WorkTarget, index: number, change: { title: string; body: string }): Promise<boolean> {
  const taskId = await taskIdOf(db, repo, target, index);
  const done = await db
    .updateTable('staged_changes')
    .set({ title: change.title, body: change.body, updated_at: sql`now()` })
    .where('task_id', '=', taskId)
    .executeTakeFirst();

  return Number(done.numUpdatedRows) > 0;
}

// What a work has staged, by its tasks' order.
export async function stagedOf(db: Db, workId: string): Promise<StagedChange[]> {
  const rows = await db
    .selectFrom('staged_changes')
    .innerJoin('tasks', 'tasks.id', 'staged_changes.task_id')
    .selectAll('staged_changes')
    .select('tasks.position')
    .where('tasks.work_id', '=', workId)
    .orderBy('tasks.position')
    .execute();

  return rows.map((r) => ({
    taskId: String(r.task_id),
    position: r.position,
    branch: r.branch,
    base: r.base,
    sha: r.sha,
    lease: r.lease,
    title: r.title,
    body: r.body,
    closes: r.closes,
  }));
}

// The same, by the work as the tick names it.
export async function stagedFor(db: Db, repo: string, target: WorkTarget): Promise<StagedChange[]> {
  const work = await lookupWork(db, repo, target);

  return work ? stagedOf(db, work.id) : [];
}

export async function dropStaged(db: Db, taskId: string): Promise<void> {
  await db.deleteFrom('staged_changes').where('task_id', '=', taskId).execute();
}
