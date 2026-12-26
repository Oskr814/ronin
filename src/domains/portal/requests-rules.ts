import type { PortalRequest, Priority, PriorityImpact, RequestStatus } from './types.js';

// The rules of a portal request (requests.ts): what each status lets the
// person and the team do, the prioritarios, and how many rounds it gets.

export const PRIORITY_IMPACTS: PriorityImpact[] = ['blocks', 'customers', 'deadline'];

// How each impact reads, for the team and for the person.
export const IMPACT_LABEL: Record<PriorityImpact, string> = {
  blocks: 'Detiene el trabajo',
  customers: 'Afecta a clientes',
  deadline: 'Tiene fecha límite',
};

// "Tiene fecha límite: 31/10/2026", or just the impact.
export function impactLine(p: Pick<Priority, 'impact' | 'deadline'>): string {
  if (p.impact !== 'deadline' || !p.deadline) return IMPACT_LABEL[p.impact];
  const [y, m, d] = p.deadline.split('-');
  return `${IMPACT_LABEL.deadline}: ${d}/${m}/${y}`;
}

// Its PR merged, or it closed: nothing waits on anyone.
export const ENDED: RequestStatus[] = ['done', 'resolved', 'declined', 'cancelled'];

// A prioritario still in the way: marked, not taken away, not over. It goes
// first in the tablero and in the person's list.
export const activePriority = (r: Pick<PortalRequest, 'priority' | 'status'>): Priority | undefined =>
  r.priority && !r.priority.removed && !ENDED.includes(r.status) ? r.priority : undefined;

// Prioritarios first, the nearest deadline first and, without one, the
// oldest; the rest as they come.
export function byPriority<T extends { number: number; priority?: { deadline?: string } | null }>(a: T, b: T): number {
  if (Boolean(a.priority) !== Boolean(b.priority)) return a.priority ? -1 : 1;
  if (!a.priority || !b.priority) return 0;
  const da = a.priority.deadline ?? '9999';
  const db = b.priority.deadline ?? '9999';
  return da === db ? a.number - b.number : da < db ? -1 : 1;
}

// When the person can write: an answer, or an adjustment to the prototype.
export const OPEN_FOR_PERSON: RequestStatus[] = ['asking', 'answered', 'proposed'];

// ronin is at it: reading it, or making its prototype or its reproduction.
export const WORKING: RequestStatus[] = ['thinking', 'minor', 'reproducing'];

// How long the message just sent from the dashboard waits before it's read
// (#1467), so it can be taken back: the same as the team's chat.
export const HOLD_MS = 3000;

// Whether they can write now. In the dashboard, also while ronin is at it.
export const writable = (r: Pick<PortalRequest, 'status' | 'inDashboard'>): boolean =>
  OPEN_FOR_PERSON.includes(r.status) || (Boolean(r.inDashboard) && WORKING.includes(r.status));

// What's left to take back the last message: which one, and how long. Null, none.
export function takeBack(r: Pick<PortalRequest, 'held' | 'messages' | 'status'>, now = Date.now()): { message: number; ms: number } | null {
  if (!r.held || r.status !== 'thinking' || r.messages.at(-1)?.id !== r.held.message) return null;
  const ms = Date.parse(r.held.at) + HOLD_MS - now;

  return ms > 0 ? { message: r.held.message, ms } : null;
}

// While the team has it (#353), until it closes: someone of the team can
// write to the person, and the person can answer them, without it going
// back to ronin (team-conversation.ts).
export const TEAM_HELD: RequestStatus[] = ['awaiting-dev', 'approved', 'fixing', 'big'];

// Its issue is ronin's: an approved prototype, or a reported error's small
// fix (#137).
export const RONINS: RequestStatus[] = ['approved', 'fixing'];

// When the person can cancel it: while nobody took it. Approved or fixing,
// its issue is assigned to ronin; the team's, cancel.ts checks no one assigned its
// issue yet.
export const CANCELLABLE: RequestStatus[] = [
  'thinking',
  'asking',
  'answered',
  'interviewing',
  'confirming',
  'minor',
  'proposed',
  'reproducing',
  'awaiting-dev',
  'big',
];

// When someone of the team can close it from the tablero (#404), with a
// reason the person gets: while it waits on the person, ronin answered, or
// ronin reads it. With an issue, only a big one, the team's: its issue
// closes with it (team-close.ts).
export const TEAM_CLOSABLE: RequestStatus[] = ['thinking', 'asking', 'answered', 'interviewing', 'confirming', 'proposed'];

// When it expires on its own (#404, expire.ts): it waits on the person, or
// ronin answered and nothing is left to do.
export const EXPIRING: RequestStatus[] = ['asking', 'interviewing', 'confirming', 'proposed', 'answered'];

// Prototypes per request: the first and up to two adjustments. A proposal
// in words only counts as one (#409).
export const MAX_PROTOTYPES = 3;

// Proposals the person saw: prototypes, and proposals in words only.
export const proposalRounds = (r: PortalRequest) => (r.prototypes?.length ?? 0) + (r.proposals ?? 0);

// The rounds the person has had since a dev last chose to do it another
// way (#739): the new approach starts its own adjustments.
export const roundsSinceRedirect = (r: PortalRequest): number => proposalRounds(r) - (r.redirects?.at(-1)?.roundsBefore ?? 0);

// The prototype the person decides on, unless the last proposal was in
// words only (#409).
export const shownPrototype = (r: PortalRequest) => (r.verdict?.prototype === false ? undefined : r.prototypes?.at(-1));

// What the fast prototype on screen proposed is again what they decide on
// (#1467): the change asked after it wasn't made. False: there's none.
export function restoreProposed(r: PortalRequest): boolean {
  const proposed = r.prototypes?.at(-1)?.proposed;
  if (!proposed) return false;

  r.verdict = proposed.verdict;
  if (proposed.technical) r.technical = proposed.technical;
  else delete r.technical;

  return true;
}

// Tries to reproduce a reported error: the first and one more with what
// the person answered.
export const MAX_REPRODUCTIONS = 2;

// Enough for every round a request can go through, with room for the
// tick's relaunches: past it, the oldest are dropped.
export const MAX_EVENTS = 200;

// Whether ronin opened its issue already, in GitHub or in another tracker.
export const hasIssue = (r: Pick<PortalRequest, 'issue' | 'work'>) => Boolean(r.issue || r.work);

// How the team calls its issue: #12, or ENG-12.
export const issueName = (r: Pick<PortalRequest, 'issue' | 'work'>) => (r.issue ? `#${r.issue.number}` : (r.work?.key ?? null));

// The diff that goes with it, for the team: a reported error's last
// reproduction's, or the last prototype's.
export const patchOf = (r: PortalRequest) => (r.bug ? r.bug.reproductions.at(-1)?.patch : shownPrototype(r)?.patch);

// Changes asked live over a request's prototypes (#1467), in all.
export const MAX_LIVE = 20;
export const liveChanges = (r: Pick<PortalRequest, 'messages'>) => r.messages.filter((m) => m.from === 'person' && m.live);

// While one is on its way, the prototype isn't decided on: it's about to
// change. One left halfway (its process died) stops holding it.
const LIVE_STALE_MS = 5 * 60_000;
export const LIVE_BUSY = 'Espera a que termine el cambio que se está haciendo en el prototipo.';
export const changingLive = (r: Pick<PortalRequest, 'messages'>, now = Date.now()): boolean =>
  liveChanges(r).some((m) => (m.live!.status === 'queued' || m.live!.status === 'working') && now - Date.parse(m.at) < LIVE_STALE_MS);

// The fast prototype on screen: its round, its version, and whether it can still be changed live.
export function pageOf(r: PortalRequest): { round: number; version: number; edits: boolean } | null {
  const shown = shownPrototype(r);
  if (!shown?.html) return null;

  return { round: shown.round, version: shown.version ?? 1, edits: r.status === 'proposed' && liveChanges(r).length < MAX_LIVE };
}

// What they pointed at in the page, as the person reads it: its words, not its tag.
export const pointedAt = (pick: { label: string }): string => /«[^»]+»/.exec(pick.label)?.[0] ?? 'la parte señalada';
