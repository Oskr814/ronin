import { sameLogin } from '@platform/github/login.js';
import { LABEL_AUTO_MERGE, LABEL_DIRECT_ISSUE, LABEL_MANAGED, LABEL_PORTAL, LABEL_STACK_PRS, LABEL_STATES } from '@platform/config/config.js';
import type { ChangeState, TaskState, WorkOrigin, WorkState } from '@platform/db/schema.js';
import { linearIdInPr, linearRefFrom, type LinearRef } from '@platform/linear/linear.js';
import type { BlockRecord } from '@platform/state/local-state.js';
import { parseSlices } from '@platform/integrations/github/checklist.js';
import { issueFromSliceBranch, issueFromSpecBranch, sliceIndexFromBranch } from '@domains/slices/stack.js';
import { LABEL_IDEA, LABEL_PROPOSAL } from '@domains/explorations/pr.js';

// From the labels to the model (#501, docs/INTEGRATIONS.md §8 step 1): what
// GitHub says today, as the works, tasks, changes and blocks the model
// would have. Pure: the GitHub read (github-read.ts) and the database
// (store.ts) are elsewhere, so this is tested with invented issues.

export interface GithubComment {
  author: string;
  body: string;
}

export interface GithubIssue {
  number: number;
  title: string;
  url: string;
  body: string;
  state: 'OPEN' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: string[];
  assignees: string[];
  // The first ones: Linear's bot leaves its linkback right after the issue opens.
  comments: GithubComment[];
}

export interface GithubPr {
  number: number;
  title: string;
  url: string;
  body: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefName: string;
  headRefOid: string | null;
  createdAt: string;
  updatedAt: string;
  labels: string[];
  // The last ones: where a spec PR says which issue its work went to.
  comments: GithubComment[];
}

export interface Snapshot {
  repo: string;
  issues: GithubIssue[];
  prs: GithubPr[];
}

export interface MappedTask {
  position: number;
  title: string;
  state: TaskState;
  prNumber: number | null;
}

export interface MappedBlock {
  reason: string;
  detail: string | null;
  unblock: Record<string, unknown>;
}

export interface MappedWork {
  number: number;
  key: string;
  url: string;
  title: string;
  // The issue's description, as it is (#501, B1).
  body: string;
  origin: WorkOrigin;
  // The portal request's number (legacy_portal_number) of a work that came from one.
  requestNumber: number | null;
  state: WorkState;
  responsible: string | null;
  options: Record<string, unknown>;
  attempts: number;
  runnerId: string | null;
  createdAt: string;
  closedAt: string | null;
  tasks: MappedTask[];
  blocks: MappedBlock[];
  linear: LinearRef | null;
  // The latest update on GitHub of the issue or any of its PRs: whether a
  // difference is GitHub having moved since the last pass.
  touchedAt: string;
}

export interface MappedChange {
  number: number;
  key: string;
  url: string;
  branch: string;
  state: ChangeState;
  headSha: string | null;
  autoMerge: boolean;
  draft: boolean;
  attempts: number;
  workNumber: number | null;
  blocks: MappedBlock[];
  createdAt: string;
  touchedAt: string;
}

// Something of today's state the model can't say as it is: noted as a
// difference on every pass until someone fixes it on GitHub.
export interface Anomaly {
  what: string;
  number: number;
  detail: string;
  touchedAt: string;
}

export interface MappedRepo {
  works: MappedWork[];
  changes: MappedChange[];
  anomalies: Anomaly[];
  // Logins of the people seen as assignees (never ronin's).
  people: string[];
}

export interface MappingContext {
  repo: string;
  // ronin's account, whose assignment and comments aren't a person's; empty
  // in personal mode (#503), where the account is the dev's.
  roninLogin: string;
  // Who is responsible for a work nobody else is assigned to: the dev, in
  // personal mode.
  defaultResponsible?: string;
  // repo_state's blocks: issue or PR number → why ronin blocked it.
  blocks: Record<string, BlockRecord>;
  // The portal requests of the repo: issue number → request number.
  requestOfIssue: Map<number, number>;
  // The numbers of the portal requests that exist.
  requestNumbers: Set<number>;
}

import { BLOCK_LABELED, BLOCK_MISSING_RESPONSIBLE, refKey } from './keys.js';

export { BLOCK_LABELED, BLOCK_MISSING_RESPONSIBLE, IMPORT_BLOCK_REASONS, refKey } from './keys.js';

const ATTEMPTS = /^ronin:attempts-(\d+)$/;
const RUNNER = /^ronin:runner-(.+)$/;
const STATE_LABELS: string[] = Object.values(LABEL_STATES);
// Every label of ronin's that means something here; any other `ronin:` one
// is a difference until someone says what it is.
const KNOWN_LABELS = new Set<string>([
  LABEL_MANAGED,
  ...STATE_LABELS,
  LABEL_DIRECT_ISSUE,
  LABEL_PORTAL,
  LABEL_PROPOSAL,
  LABEL_IDEA,
  LABEL_STACK_PRS,
  LABEL_AUTO_MERGE,
]);
// `<!-- ronin:portal P-12 -->` in the issue's body (domains/portal/issue.ts's issueMarker).
const PORTAL_MARKER = /<!-- ronin:portal P-(\d+) -->/;
// What a spec PR says once its work started (apps/api/tick/tick.ts): `🚀 Started: tracked in <issue url>`.
const SPEC_STARTED = /Started: tracked in https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/(\d+)/;

const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a);

export function attemptsOf(labels: string[]): number {
  return Math.max(0, ...labels.map((l) => Number(ATTEMPTS.exec(l)?.[1] ?? 0)));
}

export function runnerOf(labels: string[]): string | null {
  for (const l of labels) {
    const m = RUNNER.exec(l);
    if (m) return m[1];
  }
  return null;
}

export function unknownLabels(labels: string[]): string[] {
  return labels.filter((l) => (l === LABEL_MANAGED || l.startsWith('ronin:')) && !KNOWN_LABELS.has(l) && !ATTEMPTS.test(l) && !RUNNER.test(l));
}

// Where a work came from. A portal one is a request's, whatever else it
// has (ronin takes it by assignment, so it has ronin:issue-fix too); an
// exploration's the same; a spec's tracking issue has no label of its own:
// ronin:issue-fix is what tells an assigned issue apart (tick.ts's agentTaskFor).
export function originOf(labels: string[]): WorkOrigin {
  if (labels.includes(LABEL_PORTAL)) return 'request';
  if (labels.includes(LABEL_PROPOSAL)) return 'exploration';
  if (labels.includes(LABEL_DIRECT_ISSUE)) return 'assigned';
  return 'spec';
}

export function optionsOf(labels: string[], origin: WorkOrigin): Record<string, unknown> {
  return {
    ...(origin === 'exploration' ? { exploration: labels.includes(LABEL_IDEA) ? 'idea' : 'finding' } : {}),
    ...(labels.includes(LABEL_STACK_PRS) ? { stackPrs: true } : {}),
  };
}

export function changeStateOf(pr: Pick<GithubPr, 'state'>): ChangeState {
  return pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : 'open';
}

// A slice merged when its box is checked or its PR merged; waiting on
// people while its PR is open; otherwise still to do. A slice whose PR was
// closed without merging is to do again: ronin opens another.
export function taskStateOf(checked: boolean, pr: GithubPr | undefined): TaskState {
  if (checked || pr?.state === 'MERGED') return 'merged';
  if (pr?.state === 'OPEN') return 'in_review';
  return 'pending';
}

// The state of a work (INTEGRATIONS §3), for a work the import brings.
// ronin:blocked replaced the state label on GitHub, so a blocked work's state is the one its
// slices say: with a plan, in progress (or in review); without one, new.
// In review: every task still to merge has its PR open and out of draft,
// waiting on people.
export function workStateOf(issue: Pick<GithubIssue, 'state' | 'labels'>, tasks: MappedTask[], prs: Map<number, GithubPr>): WorkState {
  const has = (l: string) => issue.labels.includes(l);
  if (issue.state === 'CLOSED') return has(LABEL_STATES.done) ? 'done' : 'discarded';
  if (has(LABEL_STATES.done)) return 'done';

  const working = (): WorkState => {
    const left = tasks.filter((t) => t.state !== 'merged');
    const waiting =
      left.length > 0 &&
      left.every((t) => {
        const pr = t.prNumber !== null ? prs.get(t.prNumber) : undefined;
        return pr?.state === 'OPEN' && !pr.isDraft;
      });

    return waiting ? 'in_review' : 'in_progress';
  };

  if (has(LABEL_STATES['in-progress'])) return working();
  if (has(LABEL_STATES.ready)) return 'ready';
  if (has(LABEL_STATES.blocked)) return tasks.length ? working() : 'new';
  return 'new';
}

// The first person assigned: ronin is never one (§5).
export function responsibleOf(assignees: string[], roninLogin: string): string | null {
  return assignees.map((a) => a.toLowerCase()).find((a) => a !== roninLogin.toLowerCase()) ?? null;
}

function labeledBlock(record: BlockRecord | undefined): MappedBlock {
  return {
    reason: BLOCK_LABELED,
    detail: record?.reason ?? null,
    unblock: record ? { source: 'repo_state', at: record.at, ...(record.prUrl ? { prUrl: record.prUrl } : {}) } : {},
  };
}

// The issue a spec PR's work is on: a /spec's branch says it
// (ronin/<issue>/spec); a spec a person wrote, ronin's comment saying where it started.
function specWorkOf(pr: GithubPr, roninLogin: string): number | null {
  const fromBranch = issueFromSpecBranch(pr.headRefName);
  if (fromBranch !== null) return fromBranch;

  for (const c of pr.comments) {
    if (!sameLogin(c.author, roninLogin)) continue;

    const m = SPEC_STARTED.exec(c.body);
    if (m) return Number(m[1]);
  }

  return null;
}

const isSpecPr = (pr: GithubPr) =>
  issueFromSpecBranch(pr.headRefName) !== null ||
  (sliceIndexFromBranch(pr.headRefName) === null && !pr.headRefName.startsWith('ronin/exploration/') && pr.labels.some((l) => STATE_LABELS.includes(l)));

// What a personal installation imports of a repo (#592): only these
// issues, and the PRs that are theirs (by the branch of a slice or a spec,
// or recorded in their checklist). The repo's other issues and PRs can be a
// team ronin's.
export function ownSnapshot(snapshot: Snapshot, issues: ReadonlySet<number>): Snapshot {
  const kept = snapshot.issues.filter((i) => issues.has(i.number));
  const recorded = new Set(kept.flatMap((i) => parseSlices(i.body).flatMap((s) => (s.prNumber === null ? [] : [s.prNumber]))));
  const ownBranch = (branch: string) => {
    const issue = issueFromSliceBranch(branch) ?? issueFromSpecBranch(branch);
    return issue !== null && issues.has(issue);
  };

  return { repo: snapshot.repo, issues: kept, prs: snapshot.prs.filter((pr) => recorded.has(pr.number) || ownBranch(pr.headRefName)) };
}

export function mapRepo(snapshot: Snapshot, ctx: MappingContext): MappedRepo {
  const prs = new Map(snapshot.prs.map((pr) => [pr.number, pr]));
  const anomalies: Anomaly[] = [];
  const people = new Set<string>();
  const works: MappedWork[] = [];
  const changes = new Map<number, MappedChange>();
  const managed = snapshot.issues.filter((i) => i.labels.includes(LABEL_MANAGED));
  const workNumbers = new Set(managed.map((i) => i.number));

  // Slice PRs by their issue and slice, for a slice the checklist hasn't
  // recorded its PR on yet: the newest open one, else the newest.
  const byBranch = new Map<string, GithubPr>();
  for (const pr of [...snapshot.prs].sort((a, b) => a.number - b.number)) {
    const prev = byBranch.get(pr.headRefName);
    if (!prev || pr.state === 'OPEN' || prev.state !== 'OPEN') byBranch.set(pr.headRefName, pr);
  }

  const addChange = (pr: GithubPr, workNumber: number | null) => {
    if (changes.has(pr.number)) return;

    changes.set(pr.number, {
      number: pr.number,
      key: refKey(snapshot.repo, pr.number),
      url: pr.url,
      branch: pr.headRefName,
      state: changeStateOf(pr),
      headSha: pr.headRefOid,
      autoMerge: pr.labels.includes(LABEL_AUTO_MERGE),
      draft: pr.isDraft,
      attempts: attemptsOf(pr.labels),
      workNumber,
      blocks: pr.state === 'OPEN' && pr.labels.includes(LABEL_STATES.blocked) ? [labeledBlock(ctx.blocks[String(pr.number)])] : [],
      createdAt: pr.createdAt,
      touchedAt: pr.updatedAt,
    });

    for (const label of unknownLabels(pr.labels)) anomalies.push({ what: 'label.unknown', number: pr.number, detail: label, touchedAt: pr.updatedAt });
  };

  for (const issue of managed) {
    const anomaly = (what: string, detail: string) => anomalies.push({ what, number: issue.number, detail, touchedAt: issue.updatedAt });
    const slices = parseSlices(issue.body);
    let touchedAt = issue.updatedAt;

    const tasks: MappedTask[] = slices.map((slice) => {
      const recorded = slice.prNumber !== null ? prs.get(slice.prNumber) : undefined;
      if (slice.prNumber !== null && !recorded)
        anomaly('pr.not_found', `la slice ${slice.index + 1} apunta al pull request #${slice.prNumber}, que no se pudo leer`);
      const pr = recorded ?? (slice.checked ? undefined : byBranch.get(`ronin/${issue.number}/slice-${slice.index + 1}`));
      if (pr) touchedAt = later(touchedAt, pr.updatedAt);
      return { position: slice.index + 1, title: slice.title, state: taskStateOf(slice.checked, pr), prNumber: pr?.number ?? slice.prNumber };
    });

    for (const t of tasks) {
      const pr = t.prNumber !== null ? prs.get(t.prNumber) : undefined;
      if (pr) addChange(pr, issue.number);
    }

    const states = issue.labels.filter((l) => STATE_LABELS.includes(l) && l !== LABEL_STATES.blocked);
    if (states.length > 1) anomaly('labels.conflict', `más de un estado: ${states.join(', ')}`);
    for (const label of unknownLabels(issue.labels)) anomaly('label.unknown', label);

    let origin = originOf(issue.labels);
    let requestNumber: number | null = null;
    if (origin === 'request') {
      const fromBody = PORTAL_MARKER.exec(issue.body);
      requestNumber = ctx.requestOfIssue.get(issue.number) ?? (fromBody ? Number(fromBody[1]) : null);

      if (requestNumber === null || !ctx.requestNumbers.has(requestNumber)) {
        anomaly('request.not_found', `tiene ${LABEL_PORTAL} pero no se encontró su pedido${requestNumber !== null ? ` (P-${requestNumber})` : ''}`);
        origin = issue.labels.includes(LABEL_PROPOSAL) ? 'exploration' : 'assigned';
        requestNumber = null;
      }
    }

    const responsible = responsibleOf(issue.assignees, ctx.roninLogin) ?? ctx.defaultResponsible?.toLowerCase() ?? null;
    if (ctx.defaultResponsible) people.add(ctx.defaultResponsible.toLowerCase());
    for (const a of issue.assignees) if (a.toLowerCase() !== ctx.roninLogin.toLowerCase()) people.add(a.toLowerCase());

    const open = issue.state === 'OPEN';
    const blocks: MappedBlock[] = [];
    if (open && issue.labels.includes(LABEL_STATES.blocked)) {
      const record = ctx.blocks[String(issue.number)];
      blocks.push(labeledBlock(record));
      // A new reason for a block that already was: repo_state moved, not GitHub.
      if (record) touchedAt = later(touchedAt, record.at);
    }

    if (open && !responsible) blocks.push({ reason: BLOCK_MISSING_RESPONSIBLE, detail: null, unblock: {} });

    // Linear: its bot's linkback on the issue, or the line ronin wrote on a slice PR.
    let linear = linearRefFrom(issue.comments);
    if (!linear) {
      for (const t of tasks) {
        const id = t.prNumber !== null ? linearIdInPr(prs.get(t.prNumber)?.body ?? '') : null;
        if (id) {
          linear = { id, url: '' };
          break;
        }
      }
    }

    works.push({
      number: issue.number,
      key: refKey(snapshot.repo, issue.number),
      url: issue.url,
      title: issue.title,
      body: issue.body,
      origin,
      requestNumber,
      state: workStateOf(issue, tasks, prs),
      responsible,
      options: optionsOf(issue.labels, origin),
      attempts: attemptsOf(issue.labels),
      runnerId: runnerOf(issue.labels),
      createdAt: issue.createdAt,
      closedAt: open ? null : issue.closedAt,
      tasks,
      blocks,
      linear,
      touchedAt,
    });
  }

  // Slice PRs no checklist recorded (yet): their issue's, by the branch.
  for (const pr of snapshot.prs) {
    const issue = issueFromSliceBranch(pr.headRefName);
    if (issue !== null && workNumbers.has(issue)) addChange(pr, issue);
  }

  // Spec PRs: their change points to the work, which has no task for it.
  for (const pr of snapshot.prs.filter(isSpecPr)) {
    const work = specWorkOf(pr, ctx.roninLogin);
    if (work !== null && workNumbers.has(work)) {
      addChange(pr, work);
      const w = works.find((x) => x.number === work)!;
      w.touchedAt = later(w.touchedAt, pr.updatedAt);
    } else if (pr.labels.includes(LABEL_STATES.done) || pr.labels.includes(LABEL_STATES['in-progress'])) {
      anomalies.push({
        what: 'spec_pr.no_work',
        number: pr.number,
        detail: 'pull request de spec empezado sin un trabajo que lo tenga',
        touchedAt: pr.updatedAt,
      });
    }
  }

  for (const c of changes.values()) {
    const w = c.workNumber !== null ? works.find((x) => x.number === c.workNumber) : undefined;
    if (w) w.touchedAt = later(w.touchedAt, c.touchedAt);
  }

  return { works, changes: [...changes.values()], anomalies, people: [...people].sort() };
}
