import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { entryWithConnection } from '@platform/agents/agent-entry.js';
import { repoQuotaOut } from '@platform/quotas/gate.js';
import { sameProcess } from '@platform/workers/process.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { CHAT_CONTROL, CHAT_WORKER } from './constants.js';
import { stoppedLine, stopWaiting, waitOrStop } from './lines.js';
import { busySessions, claimStart, dropQueued, ensureSession, failWorking, getConversation, getSession, hasQueued, updateSession, workingOn } from './store.js';
import type { ChatControl, ChatDaemonRequest, ChatSession, Conversation } from './types.js';

// When a person's session in a conversation (#1079) needs a process
// (worker.ts): the API after a message, the tick for what was left waiting
// (no quota, a process a deploy took with it). And how its answer is stopped.

const tell = (db: Db, control: ChatControl) => publishQuietly(db, { type: CHAT_CONTROL, ...control });

// A process for the session, if it hasn't one: one that has it takes the
// message itself. Whether it launched one. `branch`: the open one its item
// has now; a process on another starts over with it.
export async function wake(db: Db, conversation: Conversation, login: string, branch: string | null): Promise<boolean> {
  if (conversation.repo === null) return false;

  const session = await ensureSession(db, conversation.id, login);
  if (session.status !== 'idle') tell(db, { conversation: conversation.id, login, branch });
  if (!(await claimed(db, conversation, session))) return false;

  const request: ChatDaemonRequest = { repo: conversation.repo, conversation: conversation.id, login, branch };
  launchWorker(CHAT_WORKER, request);

  return true;
}

// Whether whoever asks starts its process now: it's idle, or the one it had is gone.
async function claimed(db: Db, conversation: Conversation, session: ChatSession): Promise<boolean> {
  if (session.status === 'idle') return claimStart(db, conversation, session.login, { status: 'idle' });
  if (sameProcess(session.pid, session.pidMark)) return false;

  return claimStart(db, conversation, session.login, { status: session.status, pid: session.pid });
}

// Another agent connection chosen (#1302): a process up on the one before
// ends after its turn, and the next message starts one on this.
export async function tellConnection(db: Db, conversation: Conversation, login: string, connection: string | null): Promise<void> {
  const session = await getSession(db, conversation.id, login);
  if (session && session.status !== 'idle') tell(db, { conversation: conversation.id, login, connection });
}

// The person stops the answer to them: its process hears it and stops the
// agent. What nobody took yet leaves the queue, and a process that's gone
// leaves nothing for the tick to answer again.
export async function stopAnswer(db: Db, conversation: Conversation, login: string): Promise<void> {
  const session = await getSession(db, conversation.id, login);
  if (!session) return;

  const alive = session.status !== 'idle' && sameProcess(session.pid, session.pidMark);
  const working = await workingOn(db, conversation.id, login);
  if (alive) tell(db, { conversation: conversation.id, login, stop: true });
  if (alive && working !== null) return;

  await waitOrStop(db, conversation, login, async (trx) => {
    const dropped = await dropQueued(trx, conversation.id, login, { retake: !alive || session.status !== 'open' });
    if (working !== null) await failWorking(trx, conversation.id, login);
    if (!dropped && working === null) return false;

    await stopWaiting(trx, conversation, login);
    await stoppedLine(trx, conversation, login);

    return true;
  });
}

// The tick's pass over the active repo's: messages that wait with no process
// get one, once the repo's account has quota; a session whose process is
// gone and has nothing to answer is idle again. `branchOf`: the open branch
// its item has.
export async function sweepChats(db: Db, branchOf: (conversation: Conversation) => Promise<string | null>): Promise<void> {
  const repo = activeRepo().productRepo;
  const gone = (await busySessions(db, repo)).filter((s) => s.status === 'idle' || !sameProcess(s.pid, s.pidMark));
  if (!gone.length) return;

  const out = await repoQuotaOut(repo);
  for (const s of gone) {
    const conversation = await getConversation(db, s.conversationId);
    if (!conversation) continue;

    if (await hasQueued(db, s.conversationId, s.login)) {
      // One with another agent connection (#1302) waits on that one's quota.
      const waits = s.connectionId ? await repoQuotaOut(repo, new Date(), (entry) => entryWithConnection(db, entry, s.connectionId)) : out;
      if (!waits && (await wake(db, conversation, s.login, await branchOf(conversation)))) log.info(`chat ${s.conversationId}: se retoma lo que esperaba`);
    } else if (await claimed(db, conversation, s)) {
      await failWorking(db, s.conversationId, s.login, 'La respuesta se cortó porque ronin se reinició.');
      await updateSession(db, conversation, s.login, { status: 'idle', pid: null });
    }
  }
}
