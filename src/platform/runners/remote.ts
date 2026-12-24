import { getDb } from '../db/db.js';
import { log } from '../logger.js';
import type { AgentStep } from '../integrations/contract/agent.js';
import { ACTION_FAILED } from '../actions/loopback.js';
import { LOST_MS, type CallAnswer, type RemoteCall, type RemoteEvent, type RemoteLaunch, type RunEnd } from './protocol.js';
import { answerCall, assignRun, dropRun, dropUnclaimed, runNews, type RunNews } from './runs.js';

// A run on one of its workspace's runners, waited for from the central node
// (#1340). Whatever it changes goes through here, so when no runner takes
// it, or the one that had it is lost, it runs on the central node instead
// (null), and the lost one can't change anything any more.

const LOOK_MS = 1_000;
// A machine asks every two seconds: one that doesn't by now isn't taking work.
const PICKUP_MS = 15_000;
// The clone, on top of the agent's own time.
const PREPARE_MS = 10 * 60_000;
// Once cancelled, for the machine to say how it ended.
const CANCEL_MS = 15_000;

export interface RemoteSink {
  event(event: RemoteEvent): void | Promise<void>;
  // What ronin itself says in the run's record.
  say(step: AgentStep): void;
  // An action its agent asks for: one at a time, in order.
  call?(call: RemoteCall): Promise<CallAnswer>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runOnRunner(
  launch: RemoteLaunch,
  sink: RemoteSink,
  signal?: AbortSignal,
  { lookMs = LOOK_MS, pickupMs = PICKUP_MS, lostMs = LOST_MS, cancelMs = CANCEL_MS } = {},
): Promise<RunEnd | null> {
  const db = getDb();
  const taken = await assignRun(db, launch).catch((error) => (log.error(`${launch.label}: no se pudo asignar a un runner`, error), null));
  if (!taken) return null;

  const say = (text: string) => {
    log.info(`[${launch.label}] ${text}`);
    sink.say({ kind: 'text', text });
  };
  const central = (why: string) => {
    say(`${why} Sigue en el nodo central.`);

    return null;
  };
  const started = Date.now();
  const last = { event: '0', call: '0' };
  let claimed = false;
  // When the database last answered, and when the run was cancelled.
  let heard = started;
  let cancelled = 0;
  // The actions being done, and whether to do the ones that wait.
  let calls: Promise<void> = Promise.resolve();
  let over = false;
  const answer = async (id: string, call: RemoteCall) => {
    if (over) return;

    const said = await (sink.call?.(call) ?? Promise.reject(new Error('esta corrida no tiene acciones'))).catch((error) => {
      log.error(`[${launch.label}] la acción ${call.name} falló`, error);

      return { status: 500, payload: { error: ACTION_FAILED } };
    });
    await answerCall(db, id, said).catch((error) => log.error(`[${launch.label}] no se pudo responder la acción ${call.name}`, error));
  };

  try {
    for (;;) {
      if (signal?.aborted && !cancelled) cancelled = Date.now();
      let news: RunNews | null;
      try {
        news = await runNews(db, taken.id, last, cancelled > 0);
        heard = Date.now();
      } catch (error) {
        // The database, for a moment: it looks again.
        if (Date.now() - heard > lostMs) throw error;
        await sleep(lookMs);
        continue;
      }
      if (!news) return cancelled ? cancelledEnd : central(`El runner ${taken.runner} ya no está en ronin.`);

      if (news.claimed && !claimed) {
        claimed = true;
        say(`Corre en el runner ${taken.runner}.`);
      }
      for (const { id, event } of news.events) {
        last.event = id;
        await sink.event(event);
      }

      for (const { id, call } of news.calls) {
        last.call = id;
        calls = calls.then(() => answer(id, call));
      }

      if (news.ended) {
        if (news.ended.outcome.kind !== 'unable') return news.ended;
        return cancelled ? cancelledEnd : central(`El runner ${taken.runner} no pudo correrla: ${news.ended.outcome.message}`);
      }
      if (cancelled && (!claimed || Date.now() - cancelled > cancelMs)) return cancelledEnd;
      if (!claimed && Date.now() - started > pickupMs && (await dropUnclaimed(db, taken.id))) return central(`El runner ${taken.runner} no la tomó.`);
      if (claimed && Date.now() - news.seenAt!.getTime() > lostMs) return central(`Se perdió la conexión con el runner ${taken.runner}.`);
      if (Date.now() - started > launch.timeoutMs + PREPARE_MS + (launch.tools?.timeoutMs ?? 0))
        return { outcome: { kind: 'timed_out', output: '', message: `la corrida pasó su tiempo en el runner ${taken.runner}` }, files: [] };

      await sleep(lookMs);
    }
  } finally {
    // The one being done ends before anyone else works on the run's checkout.
    over = true;
    await calls;
    // Its row gone, the machine is refused from here on and stops the run.
    await dropRun(db, taken.id).catch((error) => log.error(`${launch.label}: no se pudo soltar el runner ${taken.runner}`, error));
  }
}

const cancelledEnd: RunEnd = { outcome: { kind: 'failed', output: '', message: 'la corrida se canceló' }, files: [] };
