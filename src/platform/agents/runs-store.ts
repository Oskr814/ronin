import { hostname } from 'node:os';
import { sql, type Selectable } from 'kysely';
import type { Db } from '../db/db.js';
import type { RunsTable } from '../db/schema.js';
import { pidAlive } from '../workers/process.js';
import type { RunContext, RunOutcome, RunSummary } from './run-record.js';

// The index of the agents' runs in Postgres (#235, stage 3.4), with
// DATABASE_URL: what the dashboard lists, without walking logs/runs/. The
// run's process writes its row when it starts (runStarted) and when it ends
// (runEnded); the transcript stays its file.

const HOST = hostname();
const runDay = (runId: string) => `${runId.slice(0, 4)}-${runId.slice(4, 6)}-${runId.slice(6, 8)}`;
const orNull = <T>(value: T | undefined): T | null => value ?? null;

export async function runStarted(db: Db, runId: string, context: RunContext, startedAt: string, pid = process.pid): Promise<void> {
  await db
    .insertInto('runs')
    .values({
      run_id: runId,
      day: runDay(runId),
      repo: context.repo,
      task_type: context.taskType,
      label: context.label,
      issue_number: orNull(context.issueNumber),
      pr_number: orNull(context.prNumber),
      work_id: orNull(context.workId),
      portal_request: orNull(context.portalRequest),
      meeting: orNull(context.meeting),
      slice_index: orNull(context.sliceIndex),
      slice_title: orNull(context.sliceTitle),
      grp: orNull(context.group),
      model: orNull(context.model),
      effort: orNull(context.effort),
      level: orNull(context.level),
      account: context.account,
      billing: orNull(context.billing),
      worktree: context.worktree,
      host: HOST,
      pid,
      started_at: startedAt,
    })
    .onConflict((oc) => oc.column('run_id').doNothing())
    .execute();
}

// A run as the index has it, with what tells whether its process is still there.
export interface IndexedRun {
  summary: RunSummary;
  pid: number | null;
  host: string | null;
}

export interface RunOf {
  repo: string;
  taskType: string;
  workId: string;
  issueNumber: number | null;
}

export interface RunEnd {
  endedAt: string;
  durationMs: number;
  outcome: RunOutcome;
  error?: string;
  steps: number;
  lastStep?: string;
}

export async function runEnded(db: Db, runId: string, end: RunEnd): Promise<void> {
  await db
    .updateTable('runs')
    .set({
      ended_at: end.endedAt,
      duration_ms: end.durationMs,
      outcome: end.outcome,
      error: orNull(end.error),
      steps: end.steps,
      last_step: orNull(end.lastStep),
      updated_at: sql<string>`now()`,
    })
    .where('run_id', '=', runId)
    .execute();
}

// The runs a work's own steps are (#1192): its plan, its parts, what's fixed
// on them and ronin's review of them. The rest that may go on about it (a
// preview, a presentation, a spike) isn't the work's.
const WORK_RUNS = ['plan', 'fix-issue', 'implement-slice', 'fix-e2e', 'fix-findings', 'review-pr'];

export interface RunningOf {
  repo: string;
  workId?: string;
  issueNumber?: number;
}

// The ones of a work still going, by its id in the model or its GitHub issue.
export async function workRunsGoing(db: Db, of: RunningOf): Promise<IndexedRun[]> {
  const { repo, workId, issueNumber } = of;
  if (workId === undefined && issueNumber === undefined) return [];

  const rows = await db
    .selectFrom('runs')
    .selectAll()
    .where('repo', '=', repo)
    .where('ended_at', 'is', null)
    .where('task_type', 'in', WORK_RUNS)
    .where(({ or, eb }) =>
      or([...(workId !== undefined ? [eb('work_id', '=', workId)] : []), ...(issueNumber !== undefined ? [eb('issue_number', '=', issueNumber)] : [])]),
    )
    .orderBy('started_at', 'desc')
    .execute();

  return rows.map((row) => ({ summary: toSummary(row), pid: row.pid, host: row.host }));
}

// A person asks to cancel them; the first who asks is who did it.
export async function askCancel(db: Db, runIds: string[], by: string): Promise<void> {
  if (!runIds.length) return;

  await db
    .updateTable('runs')
    .set({ cancel_asked_by: by, cancel_asked_at: sql<string>`now()` })
    .where('run_id', 'in', runIds)
    .where('ended_at', 'is', null)
    .where('cancel_asked_at', 'is', null)
    .execute();
}

export async function cancelAskedBy(db: Db, runId: string): Promise<string | null> {
  const row = await db.selectFrom('runs').select('cancel_asked_by').where('run_id', '=', runId).executeTakeFirst();

  return row?.cancel_asked_by ?? null;
}

// A run as its file says it, whole: for the import, and to catch up a row
// whose end didn't make it (the database was down when the run ended).
export async function putRun(db: Db, run: RunSummary, pid?: number): Promise<void> {
  const { runId, repo, taskType, label, account, billing, worktree, startedAt } = run;
  await db.deleteFrom('runs').where('run_id', '=', runId).execute();
  await runStarted(
    db,
    runId,
    {
      repo,
      taskType,
      label,
      account,
      ...(billing ? { billing } : {}),
      worktree,
      issueNumber: run.issueNumber,
      prNumber: run.prNumber,
      workId: run.workId,
      portalRequest: run.portalRequest,
      meeting: run.meeting,
      sliceIndex: run.sliceIndex,
      sliceTitle: run.sliceTitle,
      group: run.group,
      model: run.model,
      effort: run.effort,
    },
    startedAt,
    pid,
  );
  if (run.endedAt) {
    await runEnded(db, runId, {
      endedAt: run.endedAt,
      durationMs: run.durationMs ?? 0,
      outcome: run.state as RunOutcome,
      error: run.error,
      steps: run.steps,
      lastStep: run.lastStep,
    });
  } else {
    await db
      .updateTable('runs')
      .set({ steps: run.steps, last_step: orNull(run.lastStep) })
      .where('run_id', '=', runId)
      .execute();
  }
}

// The runs of these days (local, as the files' folders), newest first. One
// still going comes without its state (running or cut) nor its steps: the
// caller reads them from its file, which has them as they happen.
export async function listRunsDb(db: Db, days: string[]): Promise<IndexedRun[]> {
  if (days.length === 0) return [];
  const rows = await db.selectFrom('runs').selectAll().where('day', 'in', days).orderBy('started_at', 'desc').execute();
  return rows.map((row) => ({ summary: toSummary(row), pid: row.pid, host: row.host }));
}

// The last run of a type on a work: by its id in the model, or by its GitHub
// issue, as the run's context had it.
export async function lastRunDb(db: Db, of: RunOf): Promise<IndexedRun | null> {
  const row = await db
    .selectFrom('runs')
    .selectAll()
    .where('task_type', '=', of.taskType)
    .where(({ or, and, eb }) =>
      or([eb('work_id', '=', of.workId), ...(of.issueNumber !== null ? [and([eb('repo', '=', of.repo), eb('issue_number', '=', of.issueNumber)])] : [])]),
    )
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();

  return row ? { summary: toSummary(row), pid: row.pid, host: row.host } : null;
}

// The slices of a work that a run is on now, by their index. One whose
// process is gone, on this machine, isn't.
export async function liveSlices(db: Pick<Db, 'selectFrom'>, workId: string): Promise<Set<number>> {
  const rows = await db
    .selectFrom('runs')
    .select(['slice_index', 'pid', 'host'])
    .where('work_id', '=', workId)
    .where('slice_index', 'is not', null)
    .where('ended_at', 'is', null)
    .execute();

  return new Set(rows.filter((r) => (r.host !== null && r.host !== HOST) || (r.pid !== null && pidAlive(r.pid))).map((r) => r.slice_index!));
}

function toSummary(row: Selectable<RunsTable>): RunSummary {
  const opt = <K extends string, V>(key: K, value: V | null) => (value === null ? {} : { [key]: value }) as Partial<Record<K, V>>;
  return {
    runId: row.run_id,
    repo: row.repo,
    taskType: row.task_type,
    label: row.label,
    ...opt('issueNumber', row.issue_number),
    ...opt('prNumber', row.pr_number),
    ...opt('workId', row.work_id),
    ...opt('portalRequest', row.portal_request),
    ...opt('meeting', row.meeting),
    ...(row.slice_index === null ? {} : { sliceIndex: row.slice_index, sliceTitle: row.slice_title ?? undefined }),
    ...opt('group', row.grp),
    ...opt('model', row.model),
    ...opt('effort', row.effort),
    ...opt('level', row.level),
    account: row.account,
    ...(row.billing === 'api' ? { billing: 'api' as const } : {}),
    worktree: row.worktree,
    startedAt: row.started_at.toISOString(),
    ...(row.ended_at ? { endedAt: row.ended_at.toISOString(), durationMs: row.duration_ms ?? 0 } : {}),
    ...opt('error', row.error),
    state: (row.outcome as RunOutcome | null) ?? 'running',
    steps: row.steps,
    ...opt('lastStep', row.last_step),
  };
}

export const thisHost = (): string => HOST;
