// One portal request worked by ronin, in its own process (#114): started by
// the server when the person writes or decides (launchPortalWorker), or by
// the tick when the one before died. Reading it waits for a slot of the
// runner's shared quota like any other agent run, except the interview's
// answers (#225), read right away; a small change then waits
// for the repo's prototype lock (one app stack at a time, shared with the
// issues' /prototype) and gets its prototype, and a reported error waits
// for it too and gets reproduced (#137). An approved one, or one the
// team takes, gets its issue in the product repo (issue.ts). Holds the
// request's lock throughout, so two workers never work the same request.
import { concurrencyFor } from '@platform/config/config.js';
import { tryLockResource, unlockResource, withSlots } from '@platform/locks/locks.js';
import { takeAppTurn } from '@domains/runtime/budget.js';
import { classifyRequest, followUpRequest } from './classify.js';
import { needsIssue, openPortalIssue } from './issue.js';
import { prototypeRequest } from './prototype.js';
import { reproduceRequest } from './reproduce.js';
import { addEvent, addRoninMessage, errorLine, getRequest, noteEvent, updateRequest, updateUnlessClosed, WORKING } from './requests.js';
import { inTurn, onceHeld } from './turn.js';
import { currentTurn, superseded } from './turn-context.js';
import type { PortalRequest } from './types.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { noted } from '@platform/workers/tracked.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

const { number } = workerRequest<{ number?: number }>();

const claim = (n: number) =>
  updateRequest(n, (r) => {
    r.worker = noted(process.pid);
  });

// What brings the app up: a prototype or a reproduction, each in its turn
// of the budget of apps (domains/runtime/budget.ts).
const ON_APP = {
  prototype: {
    run: prototypeRequest,
    waiting: 'Sigo esperando turno para armar tu prototipo: hay otros en curso. Lo intento de nuevo en un rato.',
    what: 'el prototipo',
  },
  reproduce: {
    run: reproduceRequest,
    waiting: 'Sigo esperando turno para reproducir el error: hay otras copias de la aplicación en curso. Lo intento de nuevo en un rato.',
    what: 'la reproducción',
  },
} as const;

async function onApp(n: number, step: keyof typeof ON_APP): Promise<void> {
  await claim(n);
  const signal = currentTurn()?.over.signal;
  const turn = await takeAppTurn(`pedido P-${n}`, { onWait: () => noteEvent(n, { kind: 'waiting', for: 'app-turn' }), ...(signal ? { signal } : {}) });
  if (superseded()) return void (await turn?.release());
  if (!turn) {
    await updateUnlessClosed(n, (r) => {
      addRoninMessage(r, ON_APP[step].waiting);
      addEvent(r, { kind: 'failed', step, error: `sin turno para ${ON_APP[step].what} después de esperar 3 horas` });
      delete r.worker;
    });
    return;
  }
  try {
    await ON_APP[step].run(n);
  } finally {
    await turn.release();
  }
}

const pending = (r: PortalRequest | undefined): r is PortalRequest => Boolean(r && (WORKING.includes(r.status) || needsIssue(r)));

// Its request's, as far as it goes now. Each agent in a turn of its own
// (turn.ts), which the person can stop from the dashboard.
async function work(request: PortalRequest): Promise<void> {
  const n = request.number;
  if (request.status === 'thinking') {
    await claim(n);
    // The interview's answers (#225) skip the runner's queue: a short
    // read without the code, while the person waits on the page.
    if (!(await inTurn(n, () => followUpRequest(n))))
      await withSlots('portal-request', concurrencyFor(), {}, () => inTurn(n, () => classifyRequest(n)), `pedido P-${n}`);
  }
  const next = (await getRequest(n))?.status;
  // The fast one (#1467) brings no app up: only a slot, as reading it.
  if (next === 'minor' && request.inDashboard) {
    await claim(n);
    await withSlots('portal-request', concurrencyFor(), {}, () => inTurn(n, () => prototypeRequest(n)), `pedido P-${n} (prototipo)`);
  } else if (next === 'minor') await onApp(n, 'prototype');
  if (next === 'reproducing') await inTurn(n, () => onApp(n, 'reproduce'));
  // Approved, or the team's now: its issue.
  const now = await getRequest(n);
  if (now && needsIssue(now)) {
    await claim(n);
    await openPortalIssue(n);
  }
}

// The one before may be ending: a message of the dashboard (#1467) that came
// as it let go isn't left for the tick.
const LOCK_TRIES = 10;
async function lock(resource: string, inDashboard: boolean): Promise<boolean> {
  for (let tries = 1; ; tries++) {
    if (await tryLockResource(resource)) return true;
    if (!inDashboard || tries >= LOCK_TRIES) return false;

    await sleep(1000);
  }
}

async function main(): Promise<void> {
  const request = number ? await getRequest(number) : undefined;
  if (!pending(request)) return;
  const n = request.number;
  await withProductRepo(request.repo, async () => {
    const resource = `portal-${n}`;
    if (!(await lock(resource, Boolean(request.inDashboard)))) return;
    try {
      // Again while the person writes over what it was at (#1467).
      for (let now = await onceHeld(n); pending(now); now = await onceHeld(n)) {
        const turn = now.turn ?? 0;
        await work(now);
        if (((await getRequest(n))?.turn ?? 0) === turn) break;
      }
    } finally {
      await unlockResource(resource);
    }
  });
}

runWorker(`portal-worker P-${number}`, main, async (error) => {
  if (number)
    await noteEvent(number, { kind: 'failed', step: 'worker', error: errorLine(error), ...(error instanceof IntegrationError ? { code: error.code } : {}) });
});
