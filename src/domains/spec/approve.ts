import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { sameProcess } from '@platform/workers/process.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { dropSpecBranch, mergeSpecBranch, specFilesAt, specRepoDir } from '@platform/git/spec-repo.js';
import { folderInRepo, localBranchOf } from './local.js';
import { getSession, listMessages, RONIN, SPEC_WORKER, type SpecSession } from './store.js';
import { changed } from './store-sessions.js';

// Approving a spec of the specs git (#1141): its branch goes into the
// workspace's `main`, where it stays fixed, and its conversation ends. Its
// work starts in the tick (apps/api/tick/steps/approved-specs.ts), which
// runs the plan with the spec read from `main`: plan_state says how far it
// got. A spec of a pull request, from before, is approved on it.

export class ApproveRefused extends Error {}

export type PlanState = NonNullable<SpecSession['planState']>;

// A file of an approved spec, by its path in the folder.
export interface ApprovedFile {
  path: string;
  content: string;
}

// Only Markdown goes to the agents: the prototypes are HTML, long, and the spec links them.
const READ = /\.(md|markdown)$/i;

export async function approveLocalSpec(db: Db, session: SpecSession, by: string): Promise<void> {
  if (!session.specRepo) throw new ApproveRefused('este spec se aprueba en su pull request');
  if (session.status === 'closed') throw new ApproveRefused(session.outcome === 'merged' ? 'este spec ya se aprobó' : 'este spec ya terminó');
  if (!session.headSha) throw new ApproveRefused('ronin todavía no escribió el spec');
  if (await answering(db, session.id)) throw new ApproveRefused('ronin está respondiendo: el spec se aprueba cuando termine');

  const title = /^#\s+(.+)$/m.exec((await filesOf(session, localBranchOf(session.id))).find((f) => f.path === 'spec.md')?.content ?? '')?.[1]?.trim();
  const repo = specRepoDir(session.specRepo);
  await mergeSpecBranch(repo, localBranchOf(session.id), `Aprobado: ${title ?? session.issueKey} (${by})`);
  const claimed = await db
    .updateTable('spec_sessions')
    .set({
      status: 'closed',
      outcome: 'merged',
      pid: null,
      approved_by: by,
      approved_at: sql<string>`now()`,
      plan_state: 'waiting',
      ended_at: sql<string>`now()`,
    })
    .where('id', '=', session.id)
    .where('status', '<>', 'closed')
    .returning(['id', 'repo', 'issue'])
    .executeTakeFirst();
  if (!claimed) throw new ApproveRefused('este spec ya terminó');

  changed(db, claimed);
  await dropSpecBranch(repo, localBranchOf(session.id));
  // Its process takes its things down; without one, a process started for it.
  if (!sameProcess(session.pid, session.pidMark)) launchWorker(SPEC_WORKER, { repo: session.repo, session: session.id });
  log.info(`spec ${session.issueKey}: ${by} lo aprobó`);
}

// Whether ronin is answering or has messages to answer: an answer would
// write after the spec is fixed.
async function answering(db: Db, id: string): Promise<boolean> {
  return (await listMessages(db, id)).some((m) =>
    m.author === RONIN ? m.status === 'working' : m.status === 'queued' || m.status === 'told' || m.status === 'taken',
  );
}

// The approved specs of the specs git whose work hasn't started, oldest first.
export async function approvedWaiting(db: Db, repo: string): Promise<SpecSession[]> {
  const rows = await db
    .selectFrom('spec_sessions')
    .select('id')
    .where('repo', '=', repo)
    .where('spec_repo', 'is not', null)
    .where('plan_state', '=', 'waiting')
    .orderBy('approved_at')
    .execute();
  const sessions = await Promise.all(rows.map((r) => getSession(db, r.id)));

  return sessions.filter((s): s is SpecSession => s !== null);
}

export async function setPlanState(db: Db, id: string, state: PlanState): Promise<void> {
  await db.updateTable('spec_sessions').set({ plan_state: state }).where('id', '=', id).execute();
}

// The issue's approved spec of the specs git, the last one: null for an
// issue whose spec, if any, is in the product repo.
export async function approvedSpecOf(db: Db, repo: string, issue: string): Promise<SpecSession | null> {
  const row = await db
    .selectFrom('spec_sessions')
    .select('id')
    .where('repo', '=', repo)
    .where('issue', '=', issue)
    .where('spec_repo', 'is not', null)
    .where('approved_at', 'is not', null)
    .orderBy('approved_at', 'desc')
    .executeTakeFirst();

  return row ? getSession(db, row.id) : null;
}

// What the agents read of an approved spec: its Markdown files, as `main` keeps them.
export async function approvedFiles(session: SpecSession): Promise<ApprovedFile[]> {
  return (await filesOf(session, 'main')).filter((f) => READ.test(f.path));
}

async function filesOf(session: SpecSession, ref: string): Promise<ApprovedFile[]> {
  const folder = folderInRepo(session.specDir);
  const files = await specFilesAt(specRepoDir(session.specRepo!), ref, folder);

  return files.map((f) => ({ path: f.path.slice(folder.length + 1), content: f.content }));
}

// The spec.md of the issue's spec approved in ronin, for a run whose
// checkout doesn't have it (implementing a part, its review): none when
// its spec, if any, is in the repo, or when it can't be read, which the
// run goes without.
export async function approvedSpecText(repo: string, issue: string): Promise<ApprovedFile[]> {
  try {
    const session = await approvedSpecOf(getDb(), repo, issue);

    return session ? (await approvedFiles(session)).filter((f) => f.path === 'spec.md') : [];
  } catch (error) {
    log.error(`spec de ${repo} ${issue}: no se pudo leer el spec aprobado`, error);

    return [];
  }
}
