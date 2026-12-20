import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { repoQuotaOut } from '@platform/quotas/gate.js';
import { sameProcess } from '@platform/workers/process.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { publishQuietly } from '@platform/events/bus.js';
import { closePr, readPrHead } from '@domains/model/repo-code.js';
import { handMergedSpecPr } from './start.js';
import { modelWrites } from '../model/writes.js';
import { specPrStateOf, specTaken } from '../model/pr-flags.js';
import { announce, workTargetOf } from './milestones.js';
import { claimStart, getSession, hasQueued, openSessions, sessionsWithPr, SPEC_EVENT, SPEC_WORKER, updateSession, type SpecSession } from './store.js';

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

// Its issue is about to be closed from the dashboard: the spec goes first,
// and its open pull request with it, without merging. In the active repo.
// The pull request is the first step, the one that depends on the host: if
// it fails, nothing changed and the issue isn't closed; after it, trying
// again does only what's left. One merged already isn't stopped: it ends as
// the tick would end it, or it's refused until its work starts.
export async function stopToClose(db: Db, session: SpecSession, by: string): Promise<void> {
  const pr = session.prNumber;
  if (pr !== null) {
    const { state } = await readPrHead(pr);
    if (state === 'MERGED') {
      if (!specTaken(await specPrStateOf(db, session.repo, pr))) {
        throw new DomainError(`El pull request #${pr} del spec ya se mergeó y ronin está por empezar sus partes. Vuelve a intentarlo en unos minutos.`, {
          status: 409,
        });
      }

      return endWithPr(db, session, true);
    }
    if (state === 'OPEN') await closePr(pr);
  }

  await stop(db, session, by);
  await changeEnded(db, session, false);
  // Before the issue closes: whether it was delegated is read from its state.
  await announce(db, session, { kind: 'stopped', by, closing: true });
}

// Its pull request merged or closed (#772): the spec ends there. Merged,
// the tick already started its slices; closed, the issue can ask for
// another. Its job (it hears the bus) or one started for it takes its things down.
export async function endWithPr(db: Db, session: SpecSession, merged: boolean): Promise<void> {
  await updateSession(db, session.id, {
    status: 'closed',
    outcome: merged ? 'merged' : 'stopped',
    pid: null,
    ...(merged ? {} : { error: 'se cerró su pull request sin mergearlo' }),
  });
  if (!sameProcess(session.pid, session.pidMark)) launchWorker(SPEC_WORKER, { repo: session.repo, session: session.id });
  await changeEnded(db, session, merged);
  log.info(`spec ${session.issueKey}: terminó, ${merged ? 'se mergeó' : 'se cerró'} su pull request #${session.prNumber}`);
}

// Its change in the model, too: open, the work's page would keep it as its PR.
async function changeEnded(db: Db, session: SpecSession, merged: boolean): Promise<void> {
  const target = session.prNumber !== null ? await workTargetOf(db, session) : null;
  if (target === null) return;

  await modelWrites('spec')
    .workChangeEnded(target, session.prNumber!, merged)
    .catch((error: unknown) => log.error(`spec ${session.issueKey}: no se pudo anotar el fin de su pull request en el modelo`, error));
}

// The tick's pass over the active repo's: a spec whose pull request was
// merged or closed ends; messages that wait on an idle
// session (the quota came back, the runner took its job) get one, as
// does an open session whose job is gone. Not while the repo's account
// is out.
export async function sweepSpecs(db: Db): Promise<void> {
  const repo = activeRepo().productRepo;
  for (const s of await sessionsWithPr(db, repo)) {
    const state = await readPrHead(s.prNumber!)
      .then((pr) => pr.state)
      .catch(() => 'OPEN');
    if (state === 'OPEN') continue;
    // Merged by hand and not started yet (the model says, #970): the tick's assignment starts its work first (discoverAssignedSpecs).
    const started = state === 'MERGED' && specTaken(await specPrStateOf(db, repo, s.prNumber!));
    if (state === 'MERGED' && !started && (await handMergedSpecPr(s.prNumber!).catch(() => null))) continue;
    await endWithPr(db, s, state === 'MERGED');
  }

  const sessions = (await openSessions(db, repo)).filter((s) => s.status === 'idle' || s.status === 'open');
  if (!sessions.length || (await repoQuotaOut(repo))) return;

  for (const s of sessions) {
    const waiting = s.status === 'open' ? !sameProcess(s.pid, s.pidMark) : await hasQueued(db, s.id);
    if (!waiting) continue;
    const now = await getSession(db, s.id);
    if (now && (await wake(db, now))) log.info(`spec ${s.issueKey}: se retoma la conversación que esperaba`);
  }
}
