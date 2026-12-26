import type { Advance } from './advance.js';
import { MAX_CORRECTIONS, MAX_ROUNDS } from './interview.js';
import { personHistory } from './person-history.js';
import { activePriority, CANCELLABLE, changingLive, MAX_PROTOTYPES, pageOf, pointedAt, roundsSinceRedirect, takeBack, WORKING } from './requests-rules.js';
import { canReplyToTeam } from './team-conversation.js';
import { asksIfSame, followable } from './similar.js';
import type { PortalApp, PortalRequest } from './types.js';

// A request as whoever asked it sees it, in the portal and in the dashboard.

export interface SimilarView {
  number: number;
  title: string;
  // Whose, by their first name; null, theirs.
  by: string | null;
  status: PortalRequest['status'];
  advance: Advance | null;
  createdAt: string;
}

// In the dashboard (#1467) its page says how it goes, and most have the
// emails off: the answers don't promise one.
export const withoutMail = (text: string): string =>
  text
    .replace(/Te aviso aquí y por correo/g, 'Te aviso aquí')
    .replace(/; te aviso por correo[^.]*\./g, '.')
    .replace(/ ?Te aviso por correo[^.]*\./g, '');

function expiredHow(r: PortalRequest): 'unanswered' | 'answered' | null {
  if (r.status !== 'cancelled') return null;
  const e = r.events?.filter((x) => x.kind === 'expired').at(-1);
  return e?.kind === 'expired' ? (e.answered ? 'answered' : 'unanswered') : null;
}

// What the person sees of a request: never the team's technical summary,
// the prototype's instruction or its diff.
// `doing`: what ronin is doing with it now, for the dashboard (doing.ts).
// `similar`: the ones its messages name that they can open (similar-view.ts).
// `advance`: how far it is with the team (advance.ts).
export interface Seen {
  doing?: string[] | undefined;
  similar?: SimilarView[];
  advance?: Advance | null;
}
export function personView(r: PortalRequest, app: PortalApp | undefined, { doing = [], similar = [], advance = null }: Seen = {}) {
  return {
    number: r.number,
    title: r.title,
    repo: r.repo,
    app: r.app,
    appName: app ? `${app.org} · ${app.name}` : r.app,
    status: r.status,
    advance,
    // Only a conversation (#1467): nothing was asked.
    talk: Boolean(r.talk),
    // Another person's, who only reads it: whose it is, whether they'll be
    // told when it reaches the application, and whether they can ask for it.
    asker: null as string | null,
    following: false,
    followable: false,
    // It waits for them to say whether it's one of the ones listed.
    asksIfSame: asksIfSame(r),
    // What it turned out to be, once read: its steps change with it (#1467).
    kind: r.bug ? ('error' as const) : (r.verdict?.kind ?? null),
    // Whether it offers "Cancelar": for the team's, the server still checks
    // no one assigned its issue.
    cancellable: CANCELLABLE.includes(r.status),
    // Cancelled on its own (#404): nobody answered, or nothing was left to do.
    expired: expiredHow(r),
    // Whether they can answer the team now (#353): the team has it and wrote to them.
    replyToTeam: canReplyToTeam(r),
    // Approved as prioritario (#430): why, and whether the team took it away.
    priority: r.priority
      ? {
          impact: r.priority.impact,
          ...(r.priority.deadline ? { deadline: r.priority.deadline } : {}),
          reason: r.priority.reason,
          removed: Boolean(r.priority.removed),
        }
      : null,
    // It goes first in their list.
    prioritized: Boolean(activePriority(r)),
    // Adjustments the person may still ask for on the proposal.
    adjustmentsLeft: Math.max(0, MAX_PROTOTYPES - roundsSinceRedirect(r)),
    // The proposal on screen is in words only, without a prototype (#409).
    worded: r.verdict?.kind === 'minor' && r.verdict.prototype === false,
    // The interview (#225): the round on screen, of how many, and the
    // corrections to the summary still allowed.
    interview: { round: r.interview?.rounds ?? 0, rounds: MAX_ROUNDS, correctionsLeft: Math.max(0, MAX_CORRECTIONS - (r.interview?.corrections ?? 0)) },
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    // The page of the prototype on screen (#1467), and whether it's changing.
    prototype: pageOf(r),
    changing: changingLive(r),
    // In the dashboard (#1467): whether they can write to it and stop it
    // while ronin is at it, what it's doing, the message they can still take
    // back, and that they stopped it and nothing was said since.
    interruptible: Boolean(r.inDashboard) && WORKING.includes(r.status),
    doing: WORKING.includes(r.status) ? doing : [],
    takeBack: takeBack(r),
    stopped: r.status === 'asking' && Boolean(r.messages.at(-1)?.stopped),
    history: personHistory(r, advance),
    messages: r.messages.map((m) => ({
      id: m.id,
      // The team signs as one: who of them wrote stays in the tablero.
      from: m.from,
      ...(m.to ? { to: m.to } : {}),
      text: r.inDashboard && m.from === 'ronin' ? withoutMail(m.text) : m.text,
      at: m.at,
      images: m.images.map((file) => `/api/portal/requests/${r.number}/images/${file}`),
      ...(m.captions ? { captions: m.captions } : {}),
      ...(m.questions ? { questions: m.questions } : {}),
      ...(m.answers ? { answers: m.answers } : {}),
      ...(m.understood ? { understood: m.understood } : {}),
      ...(m.skipped ? { skipped: true } : {}),
      ...(m.confirmed ? { confirmed: true } : {}),
      ...(m.stopped ? { stopped: true } : {}),
      ...(m.correction ? { correction: true } : {}),
      ...(m.similar ? { similar: m.similar.flatMap((s) => similar.filter((x) => x.number === s.number)) } : {}),
      ...(m.live ? { live: { ...(m.live.pick ? { on: pointedAt(m.live.pick) } : {}), ...(m.live.version ? { version: m.live.version } : {}) } } : {}),
    })),
  };
}

export function summaryView(r: PortalRequest, app: PortalApp | undefined, advance: Advance | null = null) {
  const { messages, history: _history, ...rest } = personView(r, app, { advance });
  return { ...rest, messages: messages.length };
}

// Another person's request, to understand what was asked (#1467): the same,
// without anything to do on it but hearing when it's there.
export function otherView(r: PortalRequest, app: PortalApp | undefined, reader: { id: string; asker: string }, seen: Omit<Seen, 'doing'> = {}) {
  return {
    ...personView(r, app, seen),
    asker: reader.asker,
    following: Boolean(r.followers?.includes(reader.id)),
    followable: followable(r),
    asksIfSame: false,
    cancellable: false,
    replyToTeam: false,
    priority: null,
    adjustmentsLeft: 0,
    prototype: null,
    changing: false,
    interruptible: false,
    takeBack: null,
    stopped: false,
  };
}
