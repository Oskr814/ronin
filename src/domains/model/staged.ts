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
  // Its internal review, done on this commit (#1220): null until it ran.
  // `findings`: what it left open for a person (#1244), the review domain's Findings.
  review: StagedReview | null;
  // Its presentation, on the commit the review ended on: what Archivos
  // shows (the review domain's Presentation), or why it couldn't be made.
  presentation: StagedPresentation | null;
}

export type StagedPresentation = { data: unknown } | { error: string };

export interface StagedReview {
  sha: string;
  failed: boolean;
  note: string;
  findings?: unknown[];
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
  return describeStaged(db, await taskIdOf(db, repo, target, index), change);
}

// Its pull request's title and description, or only the description (the
// review's fixes): false while there's no commit to open it on.
export async function describeStaged(db: Db, taskId: string, change: { title?: string; body: string }): Promise<boolean> {
  const done = await db
    .updateTable('staged_changes')
    .set({ ...(change.title !== undefined ? { title: change.title } : {}), body: change.body, updated_at: sql`now()` })
    .where('task_id', '=', taskId)
    .executeTakeFirst();

  return Number(done.numUpdatedRows) > 0;
}

// The commit the review's fixes left on it: what the branch had when the
// first run started, its lease, stays.
export async function restage(db: Db, taskId: string, sha: string): Promise<void> {
  await db
    .updateTable('staged_changes')
    .set({ sha, updated_at: sql`now()` })
    .where('task_id', '=', taskId)
    .execute();
}

// What its internal review ended on, and what the pull request's status will say.
export async function markStagedReview(db: Db, taskId: string, review: StagedReview): Promise<void> {
  await db
    .updateTable('staged_changes')
    .set({
      reviewed_sha: review.sha,
      review_failed: review.failed,
      review_note: review.note,
      review_findings: review.findings?.length ? JSON.stringify(review.findings) : null,
      presentation: null,
      updated_at: sql`now()`,
    })
    .where('task_id', '=', taskId)
    .execute();
}

// Its presentation, made on the commit its review ended on.
export async function markStagedPresentation(db: Db, taskId: string, presentation: StagedPresentation): Promise<void> {
  await db
    .updateTable('staged_changes')
    .set({ presentation: JSON.stringify(presentation), updated_at: sql`now()` })
    .where('task_id', '=', taskId)
    .execute();
}

// One task's, as it is now.
export async function stagedById(db: Db, taskId: string): Promise<StagedChange | null> {
  const row = await rowsOf(db).where('staged_changes.task_id', '=', taskId).executeTakeFirst();

  return row ? fromRow(row) : null;
}

// What a work has staged, by its tasks' order.
export async function stagedOf(db: Db, workId: string): Promise<StagedChange[]> {
  const rows = await rowsOf(db).where('tasks.work_id', '=', workId).orderBy('tasks.position').execute();

  return rows.map(fromRow);
}

const rowsOf = (db: Db) =>
  db.selectFrom('staged_changes').innerJoin('tasks', 'tasks.id', 'staged_changes.task_id').selectAll('staged_changes').select('tasks.position');

type Row = Awaited<ReturnType<ReturnType<typeof rowsOf>['executeTakeFirstOrThrow']>>;

function fromRow(r: Row): StagedChange {
  return {
    taskId: String(r.task_id),
    position: r.position,
    branch: r.branch,
    base: r.base,
    sha: r.sha,
    lease: r.lease,
    title: r.title,
    body: r.body,
    closes: r.closes,
    review:
      r.reviewed_sha === null
        ? null
        : {
            sha: r.reviewed_sha,
            failed: r.review_failed,
            note: r.review_note ?? '',
            ...(Array.isArray(r.review_findings) && r.review_findings.length ? { findings: r.review_findings as unknown[] } : {}),
          },
    presentation: (r.presentation as StagedPresentation | null) ?? null,
  };
}

// Whether it still needs its internal review before going out: only a
// change with a pull request asked for, and not on the commit it has now.
// Then its presentation, once reviewed, unless the review didn't run.
export const reviewDue = (staged: StagedPhaseOf): boolean => staged.title !== null && (staged.review?.sha !== staged.sha || presentationDue(staged));

export const presentationDue = (staged: StagedPhaseOf): boolean =>
  staged.title !== null && staged.review?.sha === staged.sha && !staged.review.failed && staged.presentation === null;

// The same, by the work as the tick names it.
export async function stagedFor(db: Db, repo: string, target: WorkTarget): Promise<StagedChange[]> {
  const work = await lookupWork(db, repo, target);

  return work ? stagedOf(db, work.id) : [];
}

export async function dropStaged(db: Db, taskId: string): Promise<void> {
  await db.deleteFrom('staged_changes').where('task_id', '=', taskId).execute();
}

type StagedPhaseOf = Pick<StagedChange, 'title' | 'sha' | 'review' | 'presentation'>;

// Where it stands, for the planner and the tablero: still to be reviewed
// (and presented), or ready to go out.
export const stagedPhase = (staged: StagedPhaseOf): 'review' | 'publish' => (reviewDue(staged) ? 'review' : 'publish');

// The same, from its row's columns, for a read that joins it.
export function stagedPhaseOfRow(r: {
  title: string | null;
  sha: string;
  reviewed_sha: string | null;
  review_failed: boolean;
  presentation: unknown;
}): 'review' | 'publish' {
  return stagedPhase({
    title: r.title,
    sha: r.sha,
    review: r.reviewed_sha === null ? null : { sha: r.reviewed_sha, failed: r.review_failed, note: '' },
    presentation: (r.presentation as StagedPresentation | null) ?? null,
  });
}
