import { setTimeout as sleep } from 'node:timers/promises';
import { askCancel } from '@platform/agents/runs-store.js';
import { getDb } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { DOING_EVENT, plainStep } from './doing.js';
import { getRequest, HOLD_MS } from './requests.js';
import { withTurn, type Turn } from './turn-context.js';
import type { PortalRequest } from './types.js';

// A turn of ronin on a request asked in the dashboard (#1467): reading it,
// its prototype or its reproduction. The person can stop it, or write more:
// both move the request's `turn` on (asker-chat.ts), in another process, and
// this one, which looks every second, cuts its agent and writes nothing.
// The worker then goes on with the request as it is now.

const LOOK_MS = 1000;
// How the run's page says who cancelled it: their name stays out of it.
const BY = 'quien lo pidió';

export async function inTurn<T>(n: number, fn: () => Promise<T>, everyMs = LOOK_MS): Promise<T> {
  const request = await getRequest(n);
  // One of the portal goes on to its end, as always.
  if (!request?.inDashboard) return fn();

  const steps: string[] = [];
  const say = () => publishQuietly(getDb(), { type: DOING_EVENT, repo: request.repo, request: n, steps });
  const turn: Turn = {
    request: n,
    turn: request.turn ?? 0,
    over: new AbortController(),
    onStep: (line) => {
      const step = plainStep(line);
      if (!step || steps.at(-1) === step) return;

      steps.push(step);
      say();
    },
  };
  const look = async () => {
    const now = await getRequest(n).catch(() => undefined);
    if (now && (now.turn ?? 0) !== turn.turn) turn.over.abort();
    // Again each time: its run's row may not be written yet.
    if (turn.over.signal.aborted && turn.run) await askCancel(getDb(), [turn.run], BY).catch(() => {});
  };
  const timer = setInterval(() => void look(), everyMs);
  timer.unref();

  try {
    return await withTurn(turn, fn);
  } finally {
    clearInterval(timer);
    if (steps.splice(0).length) say();
  }
}

// The request once its last message can't be taken back anymore: until then nobody reads it.
export async function onceHeld(n: number): Promise<PortalRequest | undefined> {
  for (;;) {
    const request = await getRequest(n);
    const left = request?.held ? Date.parse(request.held.at) + HOLD_MS - Date.now() : 0;
    if (left <= 0) return request;

    await sleep(left);
  }
}
