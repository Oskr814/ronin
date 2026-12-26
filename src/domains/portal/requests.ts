import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { dayIn } from '@platform/config/timezone.js';
import type { ImageUpload, PortalRequest, RequestEvent } from './types.js';
import { documentStore } from '@platform/store/document-store.js';
import { getDb } from '@platform/db/db.js';
import { keepPortalRequest } from '@domains/model/requests/keep.js';
import { DomainError } from '@platform/errors.js';
import { changingLive, LIVE_BUSY, MAX_EVENTS, MAX_PROTOTYPES, roundsSinceRedirect, WORKING, writable } from './requests-rules.js';
import { stillCounts } from './turn-context.js';

// The portal's requests (#114): what a person asked, the conversation with
// ronin, and where it stands. One folder per request under
// <PORTAL_DATA_DIR>/requests/<n>/: request.json and the images (img/).
// Numbered across every repo (P-1, P-2…), like the people see them.

export * from './types.js';
export * from './requests-rules.js';

const requestsDir = () => join(config.portal.dataDir, 'requests');
export const requestDir = (n: number) => join(requestsDir(), String(n));
export const requestImagePath = (n: number, file: string) => join(requestsDir(), String(n), 'img', file);
export const prototypePatchPath = (n: number, file: string) => join(requestsDir(), String(n), 'proto', file);

export class RequestError extends DomainError {}

// The table portal_requests (#235, stage 2): each request one document, as
// meetings are.
const store = documentStore<PortalRequest>({
  table: 'portal_requests',
  lock: 'portalRequests',
  columns: (r) => ({ user_id: r.userId, repo: r.repo, status: r.status }),
  missing: () => {
    throw new RequestError('No existe ese pedido.');
  },
});

// What the model keeps of it (#839), once the change is saved: what
// Métricas and the autonomy read. A failure doesn't undo the change: the
// hourly import brings it.
async function keepInModel(n: number): Promise<void> {
  try {
    await keepPortalRequest(getDb(), n);
  } catch (error) {
    log.error(`portal: no se pudo copiar P-${n} al modelo`, error);
  }
}

export const getRequest = store.get;
export async function updateRequest<R>(n: number, fn: (request: PortalRequest) => R | Promise<R>): Promise<R> {
  const result = await store.update(n, fn);
  await keepInModel(n);

  return result;
}

// What a worker writes when it finishes, unless the request closed
// meanwhile — the person cancelled it, it expired, or the team closed it
// (#404), or the person stopped that turn or wrote again (turn.ts): then
// it's left as it is, and this returns undefined.
export async function updateUnlessClosed(n: number, fn: (request: PortalRequest) => void): Promise<PortalRequest | undefined> {
  return updateRequest(n, (r) => {
    if (r.status === 'cancelled' || r.status === 'declined' || !stillCounts(r)) return undefined;
    fn(r);
    return r;
  });
}

// One taken back as it was opened (#1467) is in no list, and what's only a
// conversation isn't a request.
const kept = (all: PortalRequest[]) => all.filter((r) => !r.withdrawn);
const asked = (all: PortalRequest[]) => kept(all).filter((r) => !r.talk);

export const listRequests = async (): Promise<PortalRequest[]> => asked(await store.list());

// With the conversations: what ronin may have to read.
export const listWithTalks = async (): Promise<PortalRequest[]> => kept(await store.list());

// Newest first.
export async function listRequestsOf(userId: string): Promise<PortalRequest[]> {
  return asked(await store.listWhere('user_id', userId)).reverse();
}
export async function listWithTalksOf(userId: string): Promise<PortalRequest[]> {
  return kept(await store.listWhere('user_id', userId)).reverse();
}

// Requests the person started today, by the team's clock (the same as
// exploration's, exploreTimezone).
export async function startedToday(userId: string, now = new Date()): Promise<number> {
  const today = dayIn(now, config.exploreTimezone);
  return (await listRequestsOf(userId)).filter((r) => dayIn(new Date(r.createdAt), config.exploreTimezone) === today).length;
}

// Theirs that ronin is at now: the ones waiting for them or for the team don't count.
export const workingNow = async (userId: string): Promise<number> => (await listWithTalksOf(userId)).filter((r) => WORKING.includes(r.status)).length;

// Requests the person marked prioritario today, even if the team took it
// away: they count against portal.priorityDailyLimit.
export async function prioritizedToday(userId: string, now = new Date()): Promise<number> {
  const today = dayIn(now, config.exploreTimezone);
  return (await listRequestsOf(userId)).filter((r) => r.priority && dayIn(new Date(r.priority.at), config.exploreTimezone) === today).length;
}

// The same for everyone at once, by user id (the dashboard's accounts).
export async function startedTodayByUser(now = new Date()): Promise<Map<string, number>> {
  const today = dayIn(now, config.exploreTimezone);
  const counts = new Map<string, number>();
  for (const r of await listRequests())
    if (dayIn(new Date(r.createdAt), config.exploreTimezone) === today) counts.set(r.userId, (counts.get(r.userId) ?? 0) + 1);
  return counts;
}

export async function saveImages(n: number, messageId: number, images: ImageUpload[]): Promise<string[]> {
  const names: string[] = [];
  for (const [i, image] of images.entries()) {
    const name = `${messageId}-${i + 1}.${image.ext}`;
    await mkdir(dirname(requestImagePath(n, name)), { recursive: true, mode: 0o700 });
    await writeFile(requestImagePath(n, name), image.data, { mode: 0o600 });
    names.push(name);
  }
  return names;
}

export const TITLE_MAX = 80;
export const TEXT_MAX = 4000;

const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0].trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
};

interface NewRequest {
  userId: string;
  repo: string;
  app: string;
  text: string;
  images: ImageUpload[];
  inDashboard?: true;
}

// The images are written before the request is saved: none is left
// without them.
export async function createRequest(input: NewRequest, now = new Date()): Promise<PortalRequest> {
  const request = await store.create((number) => newRequest(number, input, now));
  await keepInModel(request.number);

  return request;
}

async function newRequest(number: number, input: NewRequest, now: Date): Promise<PortalRequest> {
  const at = now.toISOString();
  const images = await saveImages(number, 1, input.images);
  const request: PortalRequest = {
    number,
    userId: input.userId,
    repo: input.repo,
    app: input.app,
    ...(input.inDashboard ? { inDashboard: true, talk: true } : {}),
    title: firstLine(input.text) || 'Pedido con imágenes',
    status: 'thinking',
    messages: [{ id: 1, from: 'person', text: input.text.trim(), images, at }],
    questions: 0,
    ...(input.inDashboard ? { held: { message: 1, at, before: null } } : {}),
    createdAt: at,
    updatedAt: at,
  };
  return request;
}

// The person's answer: only while the request waits on them; in the
// dashboard, also while ronin is at it, which reads it again with that (#1467).
export async function addPersonMessage(n: number, text: string, images: ImageUpload[], now = new Date()): Promise<PortalRequest> {
  return updateRequest(n, async (request) => {
    if (!writable(request)) throw new RequestError('Este pedido no espera una respuesta ahora.');
    if (changingLive(request)) throw new RequestError(LIVE_BUSY);
    if (request.status === 'proposed' && roundsSinceRedirect(request) >= MAX_PROTOTYPES) {
      throw new RequestError('Ya no quedan ajustes para este pedido: apruébalo o pásalo al equipo.');
    }
    const id = nextMessageId(request);
    const at = now.toISOString();
    request.messages.push({ id, from: 'person', text: text.trim(), images: await saveImages(n, id, images), at });
    if (request.inDashboard) {
      request.held = { message: id, at, before: request.status };
      request.turn = (request.turn ?? 0) + 1;
    }
    request.status = 'thinking';
    delete request.worker;
    return request;
  });
}

// Never one a message taken back had: its images have that name.
export const nextMessageId = (request: PortalRequest) => Math.max(0, request.held?.message ?? 0, ...request.messages.map((m) => m.id)) + 1;

export function addRoninMessage(request: PortalRequest, text: string, now = new Date(), shots?: { images: string[]; captions: string[] }): number {
  const id = nextMessageId(request);
  request.messages.push({ id, from: 'ronin', text, images: shots?.images ?? [], ...(shots ? { captions: shots.captions } : {}), at: now.toISOString() });
  return id;
}

// The person's note when turning a prototype down, if they left one.
export function addPersonNote(request: PortalRequest, text: string, now = new Date()): void {
  const id = nextMessageId(request);
  request.messages.push({ id, from: 'person', text, images: [], at: now.toISOString() });
}

// Distributes over the union, so each kind keeps its own fields.
type EventInput = RequestEvent extends infer E ? (E extends RequestEvent ? Omit<E, 'at'> : never) : never;

export function addEvent(request: PortalRequest, event: EventInput, now = new Date()): void {
  const events = (request.events ??= []);
  events.push({ ...event, at: now.toISOString() } as RequestEvent);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
}

// An event on its own, outside any other change to the request: never
// throws, a lost line of activity never holds a request back.
export async function noteEvent(n: number, event: EventInput, now = new Date()): Promise<void> {
  try {
    await updateRequest(n, (r) => addEvent(r, event, now));
  } catch (error) {
    log.error(`portal: no se pudo anotar un evento del pedido P-${n}`, error);
  }
}

// The first line of an error, short, for an event.
export const errorLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300);

// The request's conversation for the agent, each image staged where it
// can read it (domains/runtime's runOnApp `stage`): the request's own are in ronin's data.
export async function stagedConversation(request: Pick<PortalRequest, 'number' | 'messages'>, stage: (path: string) => Promise<string>) {
  const conversation = [];
  for (const m of request.messages) {
    const images = [];
    for (const file of m.images) images.push(await stage(requestImagePath(request.number, file)));
    conversation.push({ from: m.from, text: m.text, images });
  }
  return conversation;
}
