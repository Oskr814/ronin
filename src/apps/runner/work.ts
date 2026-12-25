import { log } from '@platform/logger.js';
import { ANSWER_MS, CLAIM_MS, EVENTS_MS, LOST_MS, type RemoteEvent, type RemoteRun, type RunEnd, type RunnerOrders } from '@platform/runners/protocol.js';
import { askUntil, type Ask } from './actions.js';
import { callAnswer, CentralError, claim, endRun, sendCall, sendEvents } from './central.js';
import type { Credential } from './credential.js';
import { runHere, type RunnerHome } from './run.js';
import { tidyDocker } from './services.js';
import { wait } from './wait.js';

// The runs of this machine (#1340): it asks for one while it has a free
// slot, tells how it goes, and hands over what it left.

const BATCH = 200;
const END_TRIES = 4;

export interface WorkOptions {
  home: RunnerHome;
  // The last orders heard; null while the central node doesn't answer.
  now(): { credential: Credential; orders: RunnerOrders } | null;
  // Told whether it has runs, or is asking for one.
  busy?(busy: boolean): void;
  claimMs?: number;
  eventsMs?: number;
}

export async function workLoop({ home, now, busy, claimMs = CLAIM_MS, eventsMs = EVENTS_MS }: WorkOptions, signal: AbortSignal): Promise<void> {
  const slots = new Map<number, Promise<void>>();
  await tidyDocker();

  while (!signal.aborted) {
    const here = now();
    const free = here && !here.orders.paused.length ? freeSlot(slots, here.orders.slots) : null;
    // What fails here, the beat says.
    busy?.(Boolean(free) || slots.size > 0);
    const run = here && free ? await claim(here.credential).catch(() => null) : null;
    if (run) {
      const going = oneRun(home, free!, here!.credential, run, signal, eventsMs)
        .catch((error) => log.error(`[${run.label}] la corrida se cortó`, error))
        .finally(() => slots.delete(free!));
      slots.set(free!, going);
      continue;
    }
    busy?.(slots.size > 0);
    await wait(claimMs, signal);
  }
  await Promise.all(slots.values());
}

function freeSlot(taken: Map<number, unknown>, slots: number): number | null {
  for (let slot = 1; slot <= slots; slot++) if (!taken.has(slot)) return slot;

  return null;
}

const refused = (error: unknown) => error instanceof CentralError && [401, 410].includes(error.status);

async function oneRun(home: RunnerHome, slot: number, credential: Credential, run: RemoteRun, stopping: AbortSignal, eventsMs: number): Promise<void> {
  log.info(`[${run.label}] empieza, de ${run.repo}`);
  const stop = new AbortController();
  const done = new AbortController();
  const pending: RemoteEvent[] = [];
  // The central node no longer has the run: nobody to tell.
  let dropped = false;
  const onStop = () => stop.abort();
  if (stopping.aborted) onStop();
  else stopping.addEventListener('abort', onStop, { once: true });

  const send = async () => {
    const batch = pending.slice(0, BATCH);
    const { cancel } = await sendEvents(credential, run.id, batch);
    pending.splice(0, batch.length);
    if (cancel) stop.abort();
  };
  const telling = (async () => {
    let heard = Date.now();
    while (!done.signal.aborted) {
      try {
        await send();
        heard = Date.now();
      } catch (error) {
        if (refused(error) || Date.now() - heard > LOST_MS) {
          dropped = true;
          stop.abort();

          return;
        }
      }
      await wait(eventsMs, done.signal);
    }
  })();

  const ask: Ask = (call) =>
    askUntil(
      () => sendCall(credential, run.id, call),
      () => callAnswer(credential, run.id, call.id),
      { gone: refused, giveUpMs: LOST_MS, everyMs: Math.min(ANSWER_MS, eventsMs) },
    );

  let end: RunEnd;
  try {
    end = await runHere(home, slot, run, (event) => pending.push(event), ask, stop.signal);
  } finally {
    done.abort();
    await telling;
    stopping.removeEventListener('abort', onStop);
  }
  if (dropped) return log.info(`[${run.label}] se detuvo: el nodo central ya no la espera`);

  if (stopping.aborted && end.outcome.kind !== 'succeeded') end = { outcome: { kind: 'unable', message: 'se apagó.', stopped: true }, files: [] };
  await handBack(async () => {
    while (pending.length) await send();
    await endRun(credential, run.id, end);
  });
  log.info(`[${run.label}] terminó: ${end.outcome.kind}`);
}

async function handBack(send: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (refused(error) || attempt === END_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
    }
  }
}
