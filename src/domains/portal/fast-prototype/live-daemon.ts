// Makes what's asked live over a request's prototype (#1467), one after
// another, with an agent whose process stays up between them so the next
// comes out in seconds. It ends after IDLE_MS without any, or when the
// request is decided on, and the next change starts another. One per
// request: a second one finds the lock taken and leaves it to the first.
// Nothing imports this file: it runs as soon as it loads (live.ts names it
// by LIVE_DAEMON).
import { serveTurns } from '@platform/agents/conversation/serve.js';
import { stopEventHub } from '@platform/events/bus.js';
import { tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import { isQuotaWait } from '@platform/quotas/gate.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { getRequest, shownPrototype } from '../requests.js';
import type { PortalRequest } from '../types.js';
import { FAILED_LIVE, finishLive, LIVE_EVENT, LIVE_WORKER, pendingLive, QUOTA_LIVE, takeLive } from './live.js';
import { openMaker, type PageMaker } from './maker.js';
import { readPage } from './pages.js';

const { number: n } = workerRequest<{ number: number }>();

const IDLE_MS = 10 * 60_000;

runWorker(`prototipo del pedido P-${n}`, async () => {
  try {
    const request = await getRequest(n);
    if (request?.status !== 'proposed') return;

    await withProductRepo(request.repo, async () => {
      const resource = `portal-proto-${n}`;
      if (!(await tryLockResource(resource))) return;
      try {
        await serve(request);
      } finally {
        await unlockResource(resource);
      }
      // Asked while this one was ending, its own process found the lock taken.
      if (pendingLive(await getRequest(n))) launchWorker(LIVE_WORKER, { number: n });
    });
  } finally {
    // Its connection would keep the process up (#1098).
    await stopEventHub();
  }
});

async function serve(request: PortalRequest): Promise<void> {
  const now = async () => (await getRequest(n)) ?? request;
  const round = shownPrototype(request)?.round;
  let maker: PageMaker | null = null;
  let making = false;
  try {
    await serveTurns(
      {
        turn: async () => {
          const asked = await takeLive(n);
          if (!asked) return 'nothing';

          making = true;
          try {
            if (!maker) {
              const r = await now();
              const from = await readPage(r, shownPrototype(r));
              maker = await openMaker(r, { ...(from !== undefined ? { from } : {}), idleMs: IDLE_MS, now });
            }
            const made = await maker.make({ instruction: asked.text, ...(asked.live!.pick ? { pick: asked.live!.pick } : {}) });
            await finishLive(n, asked, made);
          } catch (error) {
            log.error(`portal: no salió un cambio en vivo del prototipo del pedido P-${n}`, error);
            await finishLive(n, asked, null, isQuotaWait(error) ? QUOTA_LIVE : FAILED_LIVE);
            // What it left halfway isn't what's shown: the next starts from what is.
            await maker?.close();
            maker = null;
          } finally {
            making = false;
          }

          return 'done';
        },
        // Decided on, or a new round of it on its way: nothing else to change here.
        closed: async () => {
          const r = await now();
          return r.status !== 'proposed' || shownPrototype(r)?.round !== round;
        },
        busy: () => making,
        cut: async () => {
          await maker?.close();
          maker = null;
        },
        hears: (event) => event.type === LIVE_EVENT && event.request === n,
      },
      { lingerMs: IDLE_MS },
    );
  } finally {
    await (maker as PageMaker | null)?.close();
  }
}
