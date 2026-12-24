import type { Comment, CommentKind } from '@platform/commands/comment.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

// A thread on a PR's diff, as the review and its fixes name it: by its ref's
// id in the code integration (#970).
export interface ReviewThread {
  id: string;
  // The REST id of the thread's first comment: what a reply goes to, and
  // how an agent names the thread to ronin's actions (#257).
  commentId?: number;
  body: string;
  // Link to the thread's first comment — used by the external review's
  // closing message to list what is still open.
  url?: string;
}

// One ronin can resolve: its ref goes with it.
export interface OpenThread extends ReviewThread {
  ref: ExternalRef;
}

// A thread the bot opened, open or resolved, with what the external review
// needs to avoid re-raising it or contradicting it: where it is now, what
// people answered and how they reacted to it.
export interface BotThread extends OpenThread {
  isResolved: boolean;
  isOutdated: boolean;
  path: string | null;
  // The line on the current head; null once the code under it changed.
  line: number | null;
  originalLine: number | null;
  replies: Array<{ byRonin: boolean; body: string }>;
  thumbsUp: number;
  thumbsDown: number;
}

export interface ReviewAgentSpec {
  // The file name without .md — also the subagent_type the orchestrator uses.
  name: string;
  description: string;
  // Only launched in an incremental review (the delta worker).
  incrementalOnly: boolean;
  body: string;
}

export interface ReviewCriteria {
  // What every worker shares: types, origin, severity, systemic classes and
  // "No marcar".
  common: string;
  agents: ReviewAgentSpec[];
  // The common criteria plus every dimension's checklist — for whoever judges
  // findings across all dimensions (the orchestrator, the fix self-review).
  text: string;
  blobHash: string;
}

export interface ReviewCandidate {
  prNumber: number;
  headRefName: string;
  headSha: string;
  // The branch the PR merges into — its merge base with headSha is what the
  // review's commentable lines are computed against (domains/review/scope.ts).
  baseRefName: string;
  // The SHA the last review of this PR looked at, when there is one and its
  // commit is available locally — the review is incremental against it.
  previousSha?: string;
  // Every thread the bot opened on this PR, open and resolved.
  threadHistory: BotThread[];
  openThreads: OpenThread[];
  // Whether the review may run the PR's code to verify a finding with a
  // test: only for a branch on this same repo, whose author already has
  // write access. A fork's code is never executed.
  canExecute: boolean;
  mentions: Comment[];
  // One of ronin's own PRs, reviewed internally (#194, internal.ts): the
  // review prompt says so, and nothing of it is published.
  own?: boolean;
  // Asked for in ronin (#1244): what the person asked to look at above all,
  // and whether ronin opened the PR (a person can ask on ronin's own too).
  focus?: string;
  byRonin?: boolean;
  // In an incremental round, the findings it left open before (#1244): the
  // review says which ones the new commits fixed, and those close.
  known?: KnownFinding[];
  // The part it's for (#1355), and the spec.md of its work, approved in
  // ronin (#1141): it isn't in the checkout.
  part?: { title: string; body: string };
  spec?: Array<{ path: string; content: string }>;
  // A change ronin staged and hasn't published (#1220): no PR yet, prNumber
  // is 0, and its commit is already in ronin's repo. `run`: the work and
  // the part its run is recorded under, since it has no PR.
  staged?: boolean;
  run?: StagedRun;
  // A staged commit for a pull request ronin already published (#1256): its number.
  onPr?: number;
}

// Who a run on a staged change is for (#1220): its work and its part.
export interface StagedRun {
  issueNumber?: number;
  workId?: string;
  workKey?: string;
  sliceIndex: number;
}

// A non-fork PR with a trusted /fix-comments command — see
// docs/superpowers/specs/2026-08-22-trusted-external-fix-comments-design.md.
// Distinct from ReviewCandidate: no headSha (fix-comments-external always
// targets the PR's current head, same as the internal fix-comments task),
// and trigger/openThreads use the "not opened by the bot" filter instead of
// "opened by the bot".
export interface TrustedFixCandidate {
  prNumber: number;
  headRefName: string;
  trigger: Comment[];
  openThreads: ReviewThread[];
  // The general comments and the reviews' text (#1080), when there are.
  generalComments?: GeneralComment[];
}

// A general comment or a review's text, for fix-findings (#1080, general.ts).
export interface GeneralComment {
  // `issue`: a general comment, by its id; `review-body`: a review's text.
  kind: 'issue' | 'review-body';
  id: string;
  author: string;
  body: string;
  url?: string;
}

export type FindingType = 'bug' | 'decision' | 'improvement';

export type FindingSeverity = 'critical' | 'important' | 'minor';

// How sure the review is of a finding: 'high' when the code or a test it ran
// shows it, 'medium' when it depends on something it couldn't check. One it's
// less sure of isn't reported.
export type FindingConfidence = 'high' | 'medium';

// What a finding is for whoever reviews it in ronin (#1244): the kinds of
// the tablero's findings (findings/types.ts), without «covered». The type
// and severity above say what ronin publishes or fixes; this, how it's shown.
export type ReviewKind = 'bug' | 'risk' | 'behavior' | 'decision' | 'assumption' | 'shortcut';

// Whether the PR brought the problem in. It is the first thing a reader
// needs to accept or dismiss a finding, so it is a field, not prose.
export type FindingOrigin = 'new' | 'worsened' | 'preexisting';

// A race or a failure path reads as numbered steps, not one long sentence.
export interface Scenario {
  steps: string[];
  result: string;
  expected?: string;
}

export interface CodeLocation {
  path: string;
  line: number;
}

export interface ReviewFinding {
  path: string;
  line: number;
  startLine?: number;
  type: FindingType;
  severity: FindingSeverity;
  confidence?: FindingConfidence;
  // Absent in a review written before #1244: kindOfReview derives it.
  kind?: ReviewKind;
  // About what the person asked to look at above all (#1244).
  focus?: boolean;
  category: string;
  title: string;
  origin?: { kind: FindingOrigin; note?: string };
  scenario?: Scenario;
  impact: string;
  evidence: Array<CodeLocation & { note: string }>;
  verification: { status: 'verified' | 'reasoned'; reason?: string; test?: { path: string; code: string; output: string } };
  // One sentence saying what to change; the code, when there is some, goes
  // in suggestion — "replace" is GitHub's one-click block, "snippet" is plain
  // code for a fix that doesn't fit the anchored lines.
  fix?: string;
  suggestion?: { kind: 'replace' | 'snippet'; code: string };
  affectedCode: string;
  extraLocations?: CodeLocation[];
  detail?: string;
  mentionId?: number;
}

// One of the findings ronin already shows on the PR, as the review reads it.
export interface KnownFinding {
  id: string;
  kind: string;
  path: string;
  line: number;
  lineText: string;
  title: string;
}

export interface ExternalReviewOutput {
  findings: ReviewFinding[];
  resolveThreads: Array<{ threadId: string; reason: string }>;
  // Of the findings already in ronin (#1244), the ones the new commits fixed.
  resolveFindings: Array<{ findingId: string; reason: string }>;
  mentionReplies: Array<{ commentId: number; kind: CommentKind; body: string }>;
}

export interface RenderContext {
  repo: string;
  headSha: string;
  criteriaHash: string;
  mode: 'full' | 'incremental';
  // Stage 1 has no incremental scope yet: every finding is on changed code.
  scopeOf?: (finding: ReviewFinding) => 'changed' | 'reviewed';
}

export type ClosingState = 'lgtm' | 'confirmed' | { open: Array<{ url: string; title: string }> };

export type ChangedLines = Map<string, Set<number>>;

export type ReviewMode = { mode: 'full' } | { mode: 'incremental'; changed: ChangedLines };
