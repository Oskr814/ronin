import { getDb } from '../db/db.js';
import { hostLoad } from '../agents/runs.js';
import { log } from '../logger.js';
import type { AgentStep } from '../integrations/contract/agent.js';
import { ACTION_FAILED } from '../actions/loopback.js';
import { placeRun, type Placed } from './placement.js';
import { LOST_MS, type CallAnswer, type RemoteCall, type RemoteEvent, type RemoteLaunch, type RunEnd } from './protocol.js';
import { answerCall, dropRun, dropUnclaimed, runNews, type RunNews } from './runs.js';

// A run on one of its workspace's runners, waited for from the central node
// (#1340). Whatever it changes goes through here, so when the runner that
// had it is lost, or can't start it, it starts over on another one or on the
// central node (null), and the first can't change anything any more.

const LOOK_MS = 1_000;
// A machine asks every two seconds: one that doesn't by now isn't taking work.
const PICKUP_MS = 15_000;
// The clone, on top of the agent's own time.
const PREPARE_MS = 10 * 60_000;
// Once cancelled, for the machine to say how it ended.
const CANCEL_MS = 15_000;
// Between looks for a free runner, while it waits for one.
const WAIT_MS = 5_000;

export interface RemoteSink {
  event(event: RemoteEvent): void | Promise<void>;
  // What ronin itself says in the run's record.
  say(step: AgentStep): void;
  // An action its agent asks for: one at a time, in order.
  call?(call: RemoteCall): Promise<CallAnswer>;
  // It starts over elsewhere: what it changed so far goes.
  restart?(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RemoteTimes {
  lookMs?: number;
  pickupMs?: number;
  lostMs?: number;
  cancelMs?: number;
  waitMs?: number;
}

export async function runOnRunner(launch: RemoteLaunch, sink: RemoteSink, signal?: AbortSignal, times: RemoteTimes = {}): Promise<RunEnd | null> {
  const say = (text: string) => {
    log.info(`[${launch.label}] ${text}`);
    sink.say({ kind: 'text', text });
  };
  const except = new Set<string>();
  const away = new Set<string>();
  // Why the runner before didn't finish it, until it's said.
  let why = '';
  let waiting = false;

  for (;;) {
    if (signal?.aborted) return cancelledEnd;

    const placed = await placeRun(getDb(), launch, { except, away, centralLoad }).catch((error): Placed => {
      log.error(`${launch.label}: no se pudo asignar a un runner`, error);

      return waiting ? 'wait' : 'central';
    });
    if (placed === 'central') {
      if (why || waiting) say(`${why} Sigue en el nodo central.`.trim());

      return null;
    }
    if (placed === 'nobody') return { outcome: { kind: 'failed', output: '', message: `Ningún runner del workspace pudo correrla. ${why}`.trim() }, files: [] };
    if (placed === 'wait') {
      if (!waiting || why) say(`${why} Espera un runner libre.`.trim());
      waiting = true;
      why = '';
      await sleep(times.waitMs ?? WAIT_MS);
      continue;
    }

    if (why) say(`${why} Pasa a otro runner.`);
    const went = await onOne(launch, placed, sink, say, signal, times);
    if ('end' in went) return went.end;

    why = went.why;
    waiting = false;
    (went.later ? away : except).add(placed.runner.id);
    await sink.restart?.();
  }
}

function centralLoad(): number {
  const { cpu, ram } = hostLoad();

  return Math.max(cpu, ram);
}

// `later`: it may take it when it's back. Only a workspace that doesn't use
// the central node waits for it; any other goes on right away.
type Went = { end: RunEnd } | { why: string; later: boolean };

async function onOne(
  launch: RemoteLaunch,
  { runner, run }: Exclude<Placed, string>,
  sink: RemoteSink,
  say: (text: string) => void,
  signal: AbortSignal | undefined,
  { lookMs = LOOK_MS, pickupMs = PICKUP_MS, lostMs = LOST_MS, cancelMs = CANCEL_MS }: RemoteTimes,
): Promise<Went> {
  const db = getDb();
  const started = Date.now();
  const last = { event: '0', call: '0' };
  let claimed = false;
  // When the database last answered, and when the run was cancelled.
  let heard = started;
  let cancelled = 0;
  const cut = (why: string, later = false): Went => (cancelled ? { end: cancelledEnd } : { why, later });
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
        news = await runNews(db, run, last, cancelled > 0);
        heard = Date.now();
      } catch (error) {
        // The database, for a moment: it looks again.
        if (Date.now() - heard > lostMs) throw error;
        await sleep(lookMs);
        continue;
      }
      if (!news) return cut(`El runner ${runner.name} ya no está en ronin.`);

      if (news.claimed && !claimed) {
        claimed = true;
        say(`Corre en el runner ${runner.name}.`);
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
        const { outcome } = news.ended;
        if (outcome.kind !== 'unable') return { end: news.ended };

        return cut(`El runner ${runner.name} no pudo correrla: ${outcome.message}`, outcome.stopped);
      }
      if (cancelled && (!claimed || Date.now() - cancelled > cancelMs)) return { end: cancelledEnd };
      if (!claimed && Date.now() - started > pickupMs && (await dropUnclaimed(db, run))) return cut(`El runner ${runner.name} no la tomó.`, true);
      if (claimed && Date.now() - news.seenAt!.getTime() > lostMs) return cut(`Se perdió la conexión con el runner ${runner.name}.`, true);
      if (Date.now() - started > launch.timeoutMs + PREPARE_MS + (launch.tools?.timeoutMs ?? 0))
        return { end: { outcome: { kind: 'timed_out', output: '', message: `la corrida pasó su tiempo en el runner ${runner.name}` }, files: [] } };

      await sleep(lookMs);
    }
  } finally {
    // The one being done ends before anyone else works on the run's checkout.
    over = true;
    await calls;
    // Its row gone, the machine is refused from here on and stops the run.
    await dropRun(db, run).catch((error) => log.error(`${launch.label}: no se pudo soltar el runner ${runner.name}`, error));
  }
}

const cancelledEnd: RunEnd = { outcome: { kind: 'failed', output: '', message: 'la corrida se canceló' }, files: [] };
