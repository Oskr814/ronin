import { rm } from 'node:fs/promises';
import { launchPortalWorker } from './launch.js';
import { addEvent, getRequest, HOLD_MS, nextMessageId, RequestError, requestImagePath, updateRequest, WORKING } from './requests.js';
import { proposalRounds, restoreProposed, roundsSinceRedirect } from './requests-rules.js';
import type { PortalRequest, RequestStatus } from './types.js';

// What the chat of the role Pedidos does and the portal's doesn't (#1467):
// stopping ronin while it's at the request, and taking back the message just
// sent. Writing meanwhile is addPersonMessage's (requests.ts). The worker
// hears of each by the request's `turn` (turn.ts).

// The proposal on screen before, if there's one to decide on; if not, it waits for what they say.
function backTo(r: PortalRequest): RequestStatus {
  if (roundsSinceRedirect(r) <= 0) return 'asking';
  if (r.status === 'thinking' && r.verdict?.kind === 'minor' && r.verdict.prototype === false && proposalRounds(r)) return 'proposed';

  return restoreProposed(r) ? 'proposed' : 'asking';
}

export async function stopRequest(n: number, now = new Date()): Promise<PortalRequest> {
  return updateRequest(n, (r) => {
    if (!r.inDashboard || !WORKING.includes(r.status)) throw new RequestError('Ya terminó: no hay nada que detener.');

    r.status = backTo(r);
    r.turn = (r.turn ?? 0) + 1;
    r.messages.push({ id: nextMessageId(r), from: 'person', text: '', images: [], stopped: true, at: now.toISOString() });
    delete r.worker;

    return r;
  });
}

// What a request takes in going back and forth, past the time it says it has.
const SLACK_MS = 2000;

export async function withdrawMessage(
  n: number,
  message: number,
  launch: (n: number) => Promise<void> = launchPortalWorker,
  now = new Date(),
): Promise<PortalRequest> {
  let images: string[] = [];
  const request = await updateRequest(n, (r) => {
    const last = r.messages.at(-1);
    const held = r.held?.message === message && last?.id === message && r.status === 'thinking' && now.getTime() - Date.parse(r.held.at) <= HOLD_MS + SLACK_MS;
    if (!held) throw new RequestError('Ese mensaje ya se está leyendo. Se puede detener, o escribir otro.');

    images = last.images;
    r.turn = (r.turn ?? 0) + 1;
    delete r.worker;
    if (r.held!.before) {
      r.messages.pop();
      r.status = r.held!.before;
    } else {
      // The one that opened it: there was no request.
      r.status = 'cancelled';
      r.withdrawn = true;
      addEvent(r, { kind: 'cancelled' }, now);
    }

    return r;
  });
  if (request.withdrawn) return request;

  await Promise.all(images.map((file) => rm(requestImagePath(n, file), { force: true })));
  // It was at something when they wrote: back to it.
  if (WORKING.includes(request.status)) await launch(n);

  return (await getRequest(n)) ?? request;
}
