import type { ActionInput } from '@platform/actions/catalog.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { rowsOf } from '../present/diff.js';
import type { Finding } from '../present/types.js';
import type { FindingDetail } from './types.js';
import type { ReviewFinding, ReviewKind } from '../types.js';
import { lineTextIn, place } from './anchor.js';

// What a person sees of ronin's internal review on its own PR (#1244): the
// review and the findings are one step. What ronin fixes isn't shown; what
// it decided, couldn't fix, or only a person can judge stays open on the
// PR's code, with the kinds of the tablero: what it couldn't fix, as the bug
// or the risk it is (#1450).

// What a finding is when the review didn't say (one written before #1244).
export function kindOfReview(f: Pick<ReviewFinding, 'kind' | 'type'>): ReviewKind {
  if (f.kind) return f.kind;
  if (f.type === 'decision') return 'decision';

  return f.type === 'bug' ? 'bug' : 'risk';
}

export const isDecision = (f: Pick<ReviewFinding, 'type' | 'kind'>) => f.type === 'decision' || f.kind === 'decision';

// For a person to judge, without anything to fix or choose.
const TOLD: ReviewKind[] = ['behavior', 'assumption', 'shortcut'];

export interface Routed {
  // ronin fixes them: bugs and risks of the change.
  fix: ReviewFinding[];
  // ronin chooses, and leaves what it chose open.
  decide: ReviewFinding[];
  // Shown as they are.
  tell: ReviewFinding[];
}

// Of the findings to attend (not minor, not what was there before the PR).
export function routeFindings(findings: ReviewFinding[]): Routed {
  const routed: Routed = { fix: [], decide: [], tell: [] };
  for (const f of findings) {
    if (isDecision(f)) routed.decide.push(f);
    else if (TOLD.includes(kindOfReview(f))) routed.tell.push(f);
    else routed.fix.push(f);
  }

  return routed;
}

// What fix-findings gets, numbered in this order: the fixes, then the decisions.
export const toFixFindings = (r: Routed): ReviewFinding[] => [...r.fix, ...r.decide];

export type FindingOutcome = NonNullable<ActionInput<'result.report'>['findings']>[number];

// The diff the review read, and the one of the commit it ended on (its fixes
// included): the same when nothing changed.
export interface ReviewDiffs {
  before: ChangedFile[];
  after: ChangedFile[];
}

const linesOf = (f: ReviewFinding) => ({ from: f.startLine ?? f.line, to: f.line });

// Where a finding of the reviewed commit is on the one it ended on: the
// line with the same text (anchor.ts). If it can't be told, where it was.
function moved(path: string, lines: { from: number; to: number }, d: ReviewDiffs): { from: number; to: number } {
  if (d.before === d.after) return lines;

  const text = lineTextIn(d.before)(path, 'new', lines.from);
  const file = d.after.find((f) => f.path === path);
  if (text === null || !file) return lines;

  const now = place({ side: 'new', lineFrom: lines.from, lineTo: lines.to, lineText: text }, rowsOf(file.patch));

  return now ? { from: now.lineFrom, to: now.lineTo } : lines;
}

// Where the run said it left it, if that line is in the diff it ended on.
function reported(o: FindingOutcome | undefined, d: ReviewDiffs): { path: string; from: number; to: number } | null {
  if (!o?.path || !o.line || lineTextIn(d.after)(o.path, 'new', o.line) === null) return null;

  return { path: o.path, from: o.line, to: o.line };
}

// Whether anything may be left open, and on which files: without, no diff is read (#1244).
export function filesLeft(r: Routed, outcomes: FindingOutcome[] | undefined): string[] {
  const byN = new Map((outcomes ?? []).map((o) => [o.n, o]));
  const paths = new Set<string>();
  toFixFindings(r).forEach((f, i) => {
    const o = byN.get(i + 1);
    if (o ? o.outcome !== 'decided' && o.outcome !== 'open' : !r.decide.includes(f)) return;

    paths.add(f.path);
    if (o?.path) paths.add(o.path);
  });
  for (const f of r.tell) paths.add(f.path);

  return [...paths];
}

// What the card shows of it besides its text. With a note of the run (what it
// chose, or what's missing), the fix proposed before is no longer the answer.
// `shown` is the kind it's shown as: a risk it chose to leave is a decision, which has no confidence.
function detailOf(f: ReviewFinding, shown: ReviewKind, noted = false): FindingDetail {
  return {
    severity: f.severity,
    ...(f.confidence && shown !== 'decision' && !isDecision(f) ? { confidence: f.confidence } : {}),
    ...(f.fix && !noted ? { fix: f.fix } : {}),
    ...(f.suggestion && !noted ? { fixCode: f.suggestion.code } : {}),
  };
}

// A finding of a review that publishes nothing (#1244), as the tablero shows it: on its lines of the head.
export const shownOf = (f: ReviewFinding): Finding => ({
  path: f.path,
  from: f.startLine ?? f.line,
  to: f.line,
  kind: kindOfReview(f),
  title: f.title,
  text: f.impact,
  ...detailOf(f, kindOfReview(f)),
  ...(f.focus ? { focus: true } : {}),
});

// Whether the review left something it couldn't fix (#1450): a change with it isn't approved without a person.
export const anyUnfixed = (findings: Array<Pick<Finding, 'kind'>>): boolean => findings.some((f) => f.kind === 'bug' || f.kind === 'risk');

// The findings left open on the commit the review ended on, for its PR.
export function openFindings(r: Routed, outcomes: FindingOutcome[] | undefined, d: ReviewDiffs): Finding[] {
  const byN = new Map((outcomes ?? []).map((o) => [o.n, o]));
  const toFix = toFixFindings(r);
  const left: Finding[] = [];

  toFix.forEach((f, i) => {
    const o = byN.get(i + 1);
    const decision = r.decide.includes(f);
    // A fix it didn't report on is taken as done; a decision, as still open.
    const open = o ? o.outcome === 'decided' || o.outcome === 'open' : decision;
    if (!open) return;

    // What it couldn't fix is still a bug or a risk; what it chose, a decision.
    const kind = !decision && o?.outcome === 'open' ? kindOfReview(f) : 'decision';
    const at = reported(o, d) ?? { path: f.path, ...moved(f.path, linesOf(f), d) };
    left.push({
      path: at.path,
      from: at.from,
      to: at.to,
      kind,
      title: f.title,
      text: o?.note || f.impact,
      ...detailOf(f, kind, Boolean(o?.note)),
    });
  });

  for (const f of r.tell) {
    const at = moved(f.path, linesOf(f), d);
    left.push({ path: f.path, from: at.from, to: at.to, kind: kindOfReview(f), title: f.title, text: f.impact, ...detailOf(f, kindOfReview(f)) });
  }

  return left;
}

// The findings it left open, by their ids, and those about what the person asked to look at.
export function leftBy(findings: Array<{ focus?: boolean }>, ids: Array<string | null>): { left: string[]; onFocus: string[] } {
  const left = [...new Set(ids.filter((id): id is string => id !== null))];
  const onFocus = [...new Set(ids.filter((id, i): id is string => id !== null && findings[i]?.focus === true))];

  return { left, onFocus };
}
