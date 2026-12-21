import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { repoQuotaOut } from '@platform/quotas/gate.js';
import { sameProcess } from '@platform/workers/process.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { publishQuietly } from '@platform/events/bus.js';
import { announce } from './milestones.js';
import { claimStart, getSession, hasQueued, openSessions, SPEC_EVENT, SPEC_WORKER, updateSession, type SpecSession } from './store.js';

// When a spec's conversation (#772) needs a job for its turns (worker.ts,
// #841) and when its things go: the API after a message or a stop, the tick for what was left
// waiting (no quota, a process the runner took with it).

// A new session's process, for its first message.
export function start(session: Pick<SpecSession, 'repo' | 'id'>): void {
  launchWorker(SPEC_WORKER, { repo: session.repo, session: session.id });
}

// A job for its turns, if it hasn't one: an idle session's, or an open
// one's whose job is gone. One that has it takes the message after its
// turn. Whether it launched one.
export async function wake(db: Db, session: SpecSession): Promise<boolean> {
  const claimed =
    session.status === 'idle'
      ? await claimStart(db, session.id, { status: 'idle' })
      : session.status === 'open' && !sameProcess(session.pid, session.pidMark)
        ? await claimStart(db, session.id, { status: 'open', pid: session.pid })
        : false;
  if (claimed) launchWorker(SPEC_WORKER, { repo: session.repo, session: session.id });

  return claimed;
}

// The answer under way, stopped by someone of the team (#931): its process
// hears it on the bus and stops the agent; the spec goes on.
export function interruptAnswer(db: Db, session: Pick<SpecSession, 'repo' | 'issue' | 'id'>, by: string): void {
  publishQuietly(db, { type: SPEC_EVENT, repo: session.repo, issue: session.issue, session: session.id, interrupt: by });
}

// Stopped by someone of the team: closed, and its job (it hears the bus)
// or one started for it takes its things down.
export async function stop(db: Db, session: SpecSession, by: string): Promise<void> {
  await updateSession(db, session.id, { status: 'closed', outcome: 'stopped', stoppedBy: by, pid: null });
  if (!sameProcess(session.pid, session.pidMark)) launchWorker(SPEC_WORKER, { repo: session.repo, session: session.id });
}

// Its issue is about to be closed from the dashboard: the spec goes first.
export async function stopToClose(db: Db, session: SpecSession, by: string): Promise<void> {
  await stop(db, session, by);
  // Before the issue closes: whether it was delegated is read from its state.
  await announce(db, session, { kind: 'stopped', by, closing: true });
}

// The tick's pass over the active repo's: messages that wait on an idle
// session (the quota came back, the runner took its job) get one, as
// does an open session whose job is gone. Not while the repo's account
// is out.
export async function sweepSpecs(db: Db): Promise<void> {
  const repo = activeRepo().productRepo;
  const sessions = (await openSessions(db, repo)).filter((s) => s.status === 'idle' || s.status === 'open');
  if (!sessions.length || (await repoQuotaOut(repo))) return;

  for (const s of sessions) {
    const waiting = s.status === 'open' ? !sameProcess(s.pid, s.pidMark) : await hasQueued(db, s.id);
    if (!waiting) continue;
    const now = await getSession(db, s.id);
    if (now && (await wake(db, now))) log.info(`spec ${s.issueKey}: se retoma la conversación que esperaba`);
  }
}
