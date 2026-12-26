import { getDb } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { addRoninMessage, getRequest, liveChanges, MAX_LIVE, nextMessageId, pageOf, RequestError, TEXT_MAX, updateRequest } from '../requests.js';
import type { LiveChange, PortalMessage, PortalRequest } from '../types.js';
import type { PageMade } from './maker.js';
import { withPoints, writePage } from './pages.js';

// «Editar en vivo» a request's prototype (#1467): each change asked over
// the page is a message of the request's conversation, so the person, the
// team and its issue have it, and ronin's answer comes with the version it
// left. A process of its own makes them (live-daemon.ts), one at a time.

// What the bus says when a prototype changes or is asked to.
export const LIVE_EVENT = 'portal-prototype';
export const LIVE_WORKER = 'domains/portal/fast-prototype/live-worker';
// The process it starts, an app's, which stays up between changes.
export const LIVE_DAEMON = 'domains/portal/fast-prototype/live-daemon';

const changed = (r: Pick<PortalRequest, 'number' | 'repo'>) => publishQuietly(getDb(), { type: LIVE_EVENT, repo: r.repo, request: r.number });

export async function askLive(
  n: number,
  asked: { round: number; text: string; pick: LiveChange['pick'] | null },
  launch: (n: number) => void = (number) => void launchWorker(LIVE_WORKER, { number }),
  now = new Date(),
): Promise<PortalRequest> {
  const text = asked.text.trim();
  if (!text) throw new RequestError('Falta el cambio.');
  if (text.length > TEXT_MAX) throw new RequestError(`El cambio puede tener hasta ${TEXT_MAX} caracteres.`);

  const request = await updateRequest(n, (r) => {
    const page = pageOf(r);
    if (r.status !== 'proposed' || page?.round !== asked.round) throw new RequestError('Este prototipo ya no se puede cambiar.');
    if (!page.edits) throw new RequestError(`Este prototipo ya tuvo ${MAX_LIVE} cambios: se puede aprobar o pasar al equipo.`);
    r.messages.push({
      id: nextMessageId(r),
      from: 'person',
      text,
      images: [],
      live: { round: asked.round, ...(asked.pick ? { pick: asked.pick } : {}), status: 'queued' },
      at: now.toISOString(),
    });

    return r;
  });
  changed(request);
  launch(n);

  return request;
}

// The oldest one to make, now being made: a process that died may have left it halfway.
export async function takeLive(n: number): Promise<PortalMessage | null> {
  const request = await getRequest(n);
  if (request?.status !== 'proposed' || !liveChanges(request).some(waits)) return null;

  const taken = await updateRequest(n, (r) => {
    const next = r.status === 'proposed' ? liveChanges(r).find(waits) : undefined;
    if (next) next.live!.status = 'working';

    return next ?? null;
  });
  if (taken) changed(request);

  return taken;
}
const waits = (m: PortalMessage) => m.live?.status === 'queued' || m.live?.status === 'working';

export const FAILED_LIVE = 'Ese cambio no salió. Se puede volver a pedir.';
export const QUOTA_LIVE = 'Ahora no se pueden hacer más cambios. Se puede volver a pedir más tarde.';

// Whether some are still to be made: the process ended just as they were asked.
export const pendingLive = (r: PortalRequest | undefined): boolean => r?.status === 'proposed' && liveChanges(r).some((m) => m.live!.status === 'queued');

// What came of it. `made`: null, it didn't come out.
export async function finishLive(n: number, asked: PortalMessage, made: PageMade | null, failure = FAILED_LIVE, now = new Date()): Promise<void> {
  const round = asked.live!.round;
  // Closed or decided meanwhile, the page stays as it was decided on.
  const open = (r: PortalRequest | undefined) => r?.status === 'proposed' && pageOf(r)?.round === round;
  if (made?.html && open(await getRequest(n))) await writePage(n, round, made.html);

  const request = await updateRequest(n, (r) => {
    const message = r.messages.find((m) => m.id === asked.id);
    if (message?.live) message.live.status = made ? 'done' : 'failed';
    if (!open(r)) return r;

    const page = r.prototypes!.find((p) => p.round === round)!;
    let version: number | undefined;
    if (made?.html) version = page.version = (page.version ?? 1) + 1;
    if (made) page.team = withPoints(page, made.team);
    const said = made ? made.said || (version ? 'Listo.' : 'Ese cambio no se hizo: el prototipo queda como estaba.') : failure;
    const id = addRoninMessage(r, said, now);
    r.messages.find((m) => m.id === id)!.live = { round, ...(version ? { version } : {}) };

    return r;
  });
  changed(request);
}
