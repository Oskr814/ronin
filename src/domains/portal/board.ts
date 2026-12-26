import { readFile } from 'node:fs/promises';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { PatchScope } from './types.js';
import type { PortalUser } from '@domains/access/types.js';
import {
  activePriority,
  hasIssue,
  patchOf,
  prototypePatchPath,
  requestImagePath,
  TEAM_HELD,
  type PortalMessage,
  type PortalRequest,
  type PriorityImpact,
  type RequestEvent,
  type Verdict,
} from './requests.js';
import { patchScope } from './team-notes.js';
import { leftToTeam } from './interview.js';
import type { RunSummary } from '@platform/agents/runs.js';
import { expiry } from './expire.js';

// The request portal's requests on the dashboard (#132): every one of the
// repos the session sees, for anyone who sees them (the accounts stay the
// admins', portal/admin.ts). A request has no issue until ronin opens one,
// so its page is its own: the conversation, what ronin did with it (its
// events and its runs) and, once it has them, its issue's and PR's runs.

// Who it waits on now: the person (to answer, decide, or answer the
// interview and confirm its summary, #225), ronin (reading it,
// drawing a prototype, reproducing an error, opening its issue, making the
// change) or the dev
// team (deciding whether ronin makes it, #353; its issue, or approving the
// PR). Null: nobody — closed, or ronin
// answered and the person may write again if they want.
export type WaitsOn = 'person' | 'ronin' | 'team' | null;

export function waitsOn(r: Pick<PortalRequest, 'status' | 'issue' | 'work' | 'pr' | 'personReplied'>): WaitsOn {
  // The person answered the team (#353): it's the team's to read.
  if (r.personReplied) return 'team';
  switch (r.status) {
    case 'thinking':
    case 'minor':
    case 'reproducing':
      return 'ronin';
    case 'asking':
    case 'interviewing':
    case 'confirming':
    case 'proposed':
      return 'person';
    case 'awaiting-dev':
      return 'team';
    case 'approved':
    case 'fixing':
      return r.pr ? 'team' : 'ronin';
    case 'big':
      return hasIssue(r) ? 'team' : 'ronin';
    default:
      return null;
  }
}

export const isOpen = (r: Pick<PortalRequest, 'status'>) => !['done', 'resolved', 'declined', 'cancelled'].includes(r.status);

// The runs that were about it: its own (portal-request, portal-prototype,
// portal-reproduce)
// and, once it has them, its issue's and its PR's.
export function requestRuns(r: Pick<PortalRequest, 'number' | 'repo' | 'issue' | 'pr'>, runs: RunSummary[]): RunSummary[] {
  return runs.filter(
    (run) =>
      run.repo === r.repo &&
      (run.portalRequest === r.number || (r.issue && run.issueNumber === r.issue.number) || (r.pr && (run.prNumber === r.pr || run.issueNumber === r.pr))),
  );
}

// A big request's PR: the team's, or one of ronin's slices on its issue.
// ronin keeps only the PR of a request it makes itself (follow.ts), so the
// big one's is read from the open PRs GitHub links to its issue
// (items/github.ts linkPrs), the lowest when there are several. Read on
// every visit, never kept: it changes as slices merge.
export function withTeamPr(r: PortalRequest, prIssue: Record<number, number> | undefined): PortalRequest {
  if (r.status !== 'big' || r.pr || !r.issue || !prIssue) return r;
  const pr = Object.entries(prIssue)
    .filter(([, issue]) => issue === r.issue!.number)
    .map(([n]) => Number(n))
    .sort((a, b) => a - b)[0];
  return pr ? { ...r, pr } : r;
}

const appName = (entries: RepoEntry[], r: PortalRequest) => entries.find((e) => e.productRepo === r.repo)?.portal?.apps[r.app]?.name ?? r.app;
// The team's last word to the person, while the team has it: the last
// message between them is the team's. Null once the person answers it.
function teamWrote(r: PortalRequest): { by: string; at: string } | null {
  if (!TEAM_HELD.includes(r.status)) return null;
  const last = r.messages.filter((m) => m.from === 'team' || m.to === 'team').at(-1);
  return last?.from === 'team' ? { by: last.by ?? '', at: last.at } : null;
}

const lastAt = (r: PortalRequest, runs: RunSummary[]) => [r.updatedAt, ...runs.map((run) => run.endedAt ?? run.startedAt)].sort().at(-1)!;

export interface RequestRow {
  number: number;
  repo: string;
  app: string;
  appName: string;
  title: string;
  status: PortalRequest['status'];
  waitsOn: WaitsOn;
  // A run of it is going right now.
  running: boolean;
  person: string;
  issue?: number;
  // Its issue in another tracker (#501, B7d): its key and URL.
  work?: { key: string; url: string };
  pr?: number;
  prototypes: number;
  proposals: number;
  worded: boolean;
  questions: number;
  decision?: 'approved' | 'rejected';
  verdict?: Verdict['kind'];
  // A reported error (#137).
  bug: boolean;
  // The person answered the team and nobody of the team opened it since (#353).
  personReplied: boolean;
  // The team wrote to the person last, and who.
  teamWrote: { by: string; at: string } | null;
  // Approved as prioritario and still open (#430): it goes first.
  priority: { impact: PriorityImpact; deadline?: string } | null;
  createdAt: string;
  // Its last change or its last run's, whichever is later.
  lastAt: string;
}

function priorityOf(r: PortalRequest): RequestRow['priority'] {
  const p = activePriority(r);
  return p ? { impact: p.impact, ...(p.deadline ? { deadline: p.deadline } : {}) } : null;
}

export function requestRow(r: PortalRequest, user: PortalUser | undefined, entries: RepoEntry[], runs: RunSummary[]): RequestRow {
  const own = requestRuns(r, runs);
  return {
    number: r.number,
    repo: r.repo,
    app: r.app,
    appName: appName(entries, r),
    title: r.title,
    status: r.status,
    waitsOn: waitsOn(r),
    running: own.some((run) => run.state === 'running'),
    person: user?.name ?? 'Cuenta borrada',
    ...(r.issue ? { issue: r.issue.number } : {}),
    ...(r.work ? { work: { key: r.work.key, url: r.work.url } } : {}),
    ...(r.pr ? { pr: r.pr } : {}),
    prototypes: r.prototypes?.length ?? 0,
    // Proposals in words only (#409), and whether the last one was.
    proposals: r.proposals ?? 0,
    worded: r.verdict?.kind === 'minor' && r.verdict.prototype === false,
    questions: r.questions,
    ...(r.decision ? { decision: r.decision.kind } : {}),
    ...(r.verdict ? { verdict: r.verdict.kind } : {}),
    bug: Boolean(r.bug),
    personReplied: Boolean(r.personReplied),
    teamWrote: teamWrote(r),
    priority: priorityOf(r),
    createdAt: r.createdAt,
    lastAt: lastAt(r, own),
  };
}

// One line of its activity, oldest first: a message, one of its events, or
// a run.
export type ActivityEntry =
  | { type: 'message'; at: string; message: PortalMessage; first: boolean; prototype?: number }
  | { type: 'event'; at: string; event: RequestEvent }
  | { type: 'run'; at: string; run: RunSummary };

// Requests from before #132 have no events: what's in them anyway (the
// verdict, the decision) stands in, and their issue goes last, with no time.
function legacyEvents(r: PortalRequest): RequestEvent[] {
  const out: RequestEvent[] = [];
  if (r.verdict) out.push({ kind: 'classified', verdict: r.verdict.kind, at: r.verdict.at });
  if (r.decision) out.push({ kind: 'decided', decision: r.decision.kind, at: r.decision.at });
  return out.filter((e) => e.at);
}

export function activity(r: PortalRequest, runs: RunSummary[]): { entries: ActivityEntry[]; untimed: RequestEvent[] } {
  const events = r.events?.length ? r.events : legacyEvents(r);
  const prototypeOf = new Map((r.prototypes ?? []).map((p) => [p.messageId, p.round]));
  const entries: ActivityEntry[] = [
    ...r.messages.map((message, i): ActivityEntry => ({
      type: 'message',
      at: message.at,
      message,
      first: i === 0,
      ...(prototypeOf.has(message.id) ? { prototype: prototypeOf.get(message.id) } : {}),
    })),
    ...events.map((event): ActivityEntry => ({ type: 'event', at: event.at, event })),
    ...runs.map((run): ActivityEntry => ({ type: 'run', at: run.startedAt, run })),
  ];
  // Stable: at the same instant, the order above (a reply before its email).
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const untimed: RequestEvent[] =
    !r.events?.length && r.issue
      ? [{ kind: 'issue', number: r.issue.number, team: r.status !== 'approved' && r.status !== 'fixing' && r.status !== 'done', at: '' }]
      : [];
  return { entries, untimed };
}

function expiryOf(r: PortalRequest) {
  const e = expiry(r);
  return e ? { expiresAt: e.expiresAt.toISOString(), remindAt: e.remindAt?.toISOString() ?? null, remindedAt: e.remindedAt?.toISOString() ?? null } : null;
}

// What its diff touches, for the dev who decides (#406): only while it
// waits for one, read from its last prototype's or reproduction's diff.
export async function decisionScope(r: PortalRequest): Promise<PatchScope | null> {
  const file = r.status === 'awaiting-dev' ? patchOf(r) : undefined;
  if (!file) return null;
  const patch = await readFile(prototypePatchPath(r.number, file), 'utf8').catch(() => null);
  return patch ? patchScope(patch) : null;
}

export function requestDetail(r: PortalRequest, user: PortalUser | undefined, entries: RepoEntry[], runs: RunSummary[], scope: PatchScope | null = null) {
  const own = requestRuns(r, runs);
  return {
    ...requestRow(r, user, entries, runs),
    email: user?.email ?? null,
    messages: r.messages,
    verdict: r.verdict ?? null,
    prototypes: r.prototypes ?? [],
    bug: r.bug ?? null,
    decision: r.decision ?? null,
    // A dev's decision before ronin made it (#353): never their token.
    devDecision: r.devDecision
      ? {
          kind: r.devDecision.kind,
          by: r.devDecision.by,
          at: r.devDecision.at,
          ...(r.devDecision.reason ? { reason: r.devDecision.reason } : {}),
          ...(r.devDecision.answers ? { answers: r.devDecision.answers } : {}),
          ...(r.devDecision.note ? { note: r.devDecision.note } : {}),
          ...(r.devDecision.approach ? { approach: r.devDecision.approach } : {}),
        }
      : null,
    direct: r.direct ?? null,
    // The questions the person left for the team, for «Antes de aprobar» (#1467).
    undecided: leftToTeam(r),
    // What ronin plans to touch and the scope the rules give it (#739).
    technical: r.technical
      ? { scope: r.technical.estimate.scope, reasons: r.technical.estimate.reasons, approach: r.technical.proposal.approach, files: r.technical.proposal.files }
      : null,
    // The interview of a big request (#225): rounds, corrections, how it ended.
    interview: r.interview ?? null,
    issue: r.issue ?? null,
    pr: r.pr ?? null,
    // The release its change went out in (#158).
    deployed: r.deployed ?? null,
    // Waiting on the person (#404): when it expires, and the reminder.
    expiry: expiryOf(r),
    // Why the team closed it, and who.
    closeNote: r.closeNote ?? null,
    // Why the person marked it prioritario, and, if the team took it away,
    // who and why (#430). The row's priority is whether it still is.
    priorityNote: r.priority ?? null,
    // What its diff touches, while a dev decides it (#406).
    scope,
    activity: activity(r, own),
    runs: [...own].sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
  };
}

// A file of the request, by the name it has in request.json: never a path
// the URL makes up.
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export async function requestImage(r: PortalRequest, file: string): Promise<{ type: string; data: Buffer } | null> {
  if (!r.messages.some((m) => m.images.includes(file))) return null;
  const type = IMAGE_TYPES[file.split('.').pop()?.toLowerCase() ?? ''];
  if (!type) return null;
  try {
    return { type, data: await readFile(requestImagePath(r.number, file)) };
  } catch {
    return null;
  }
}

export async function requestPatch(r: PortalRequest, round: number, of: 'prototype' | 'reproduction' = 'prototype'): Promise<string | null> {
  const file = (of === 'prototype' ? r.prototypes : r.bug?.reproductions)?.find((p) => p.round === round)?.patch;
  if (!file) return null;
  return readFile(prototypePatchPath(r.number, file), 'utf8').catch(() => null);
}

// The page of a fast prototype (#1467), by its round.
export async function requestPage(r: PortalRequest, round: number): Promise<{ html: string; version: number } | null> {
  const p = r.prototypes?.find((x) => x.round === round);
  if (!p?.html) return null;
  const html = await readFile(prototypePatchPath(r.number, p.html), 'utf8').catch(() => null);

  return html === null ? null : { html, version: p.version ?? 1 };
}
