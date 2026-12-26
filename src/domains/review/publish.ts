import { askedOf } from './work-text.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { reviewTask } from './prompts.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import { loadReviewCriteria } from './criteria.js';
import type { ReviewCriteria, ExternalReviewOutput, ReviewFinding, ReviewMode, ClosingState, RenderContext, ReviewCandidate, ReviewThread } from './types.js';
import { parseReviewOutput } from './output.js';
import {
  applyScopeRules,
  changedLinesSince,
  commentableLines,
  dedupeAgainstOpenThreads,
  diffContext,
  formatChangedLines,
  isOnChangedCode,
  placeFindings,
} from './scope.js';
import { neutralizeMentions, renderClosing, renderFindingComment, renderReviewSummary, reviewMarker } from './render.js';
import { ActionRefused } from '@platform/actions/catalog.js';
import { githubWeb } from '@platform/integrations/github/web.js';

// The external review end to end: run the agent, validate the findings.json
// it wrote, place and render every finding, and publish through the code
// integration, as the connection (#970) — the agent itself never writes to
// GitHub. Shared by tick.ts and scripts/review-dry-run.ts.
// See docs/DESIGN.md §4.1.

export interface RunExternalReviewOptions {
  // Render everything into this Markdown file, as it was published before #1244.
  dryRun: { outFile: string };
}

// Outside the worktree on purpose: runAgentTask deletes the external
// review worktree as soon as the agent exits, before this file is read. A
// directory of its own per run: the agent's user writes only there (#257,
// agent-task.ts's sealed runs).
function outputDirFor(candidate: ReviewCandidate): string {
  const name = candidate.staged ? `staged-${candidate.headSha}` : `${candidate.prNumber}-${candidate.headSha}`;
  return join(activeRepo().worktreeBasePath, 'external-review-out', name);
}

// The title of a thread ronin opened, for the closing message: the first
// "### " heading of its body, without the bold markers.
export function threadTitle(body: string): string {
  const heading = body.split('\n').find((line) => line.startsWith('### '));
  return heading ? heading.slice(4).replace(/\*\*/g, '').trim() : 'Observación abierta';
}

export function closingState(openThreads: ReviewThread[], resolvedIds: Set<string>, prUrl: string): ClosingState {
  const remaining = openThreads.filter((t) => !resolvedIds.has(t.id));
  if (remaining.length > 0) return { open: remaining.map((t) => ({ url: t.url ?? prUrl, title: threadTitle(t.body) })) };
  return resolvedIds.size > 0 ? 'confirmed' : 'lgtm';
}

// What the review found on one PR head, validated and within its scope:
// the agent run up to here, without publishing anything. Shared by the
// external review and the internal one of ronin's own PRs (internal.ts).
export interface ReviewRun {
  criteria: ReviewCriteria;
  scope: ReviewMode;
  output: ExternalReviewOutput;
  findings: ReviewFinding[];
  dropped: Array<{ index: number; reason: string }>;
  droppedByScope: Array<{ finding: ReviewFinding; reason: string }>;
  droppedAsDuplicate: Array<{ finding: ReviewFinding; threadId: string }>;
  prepMs: number;
  agentMs: number;
  // When the agent started, for the time spent after it.
  agentStart: number;
}

// Shows a finding confirmed before the review ends (#1470): false if it isn't on lines of the diff.
export type ShowConfirmed = (finding: ReviewFinding) => Promise<boolean>;

export async function reviewPr(candidate: ReviewCandidate, show?: ShowConfirmed): Promise<ReviewRun> {
  const start = Date.now();
  const criteria = await loadReviewCriteria();
  const outputDir = outputDirFor(candidate);
  const outputPath = join(outputDir, 'findings.json');
  // Next to the output, not in it: ronin writes it and the agent only reads it.
  const agentsPath = `${outputDir}.agents.json`;
  // A leftover from an earlier failed run must never be mistaken for this
  // run's output.
  await host().fs.rm(outputDir, { recursive: true, force: true });
  await host().fs.mkdir(outputDir, { recursive: true });

  try {
    // Incremental against the last reviewed SHA when there is one: the
    // changed lines go into the prompt, and the scope rules below use them.
    // diffContext fetches the PR head and the base: it goes first so every
    // other git call on headSha finds it.
    const diff = await diffContext(candidate.prNumber, candidate.headSha, candidate.baseRefName);
    const scope: ReviewMode = candidate.previousSha
      ? { mode: 'incremental', changed: await changedLinesSince(candidate.previousSha, candidate.headSha, candidate.baseRefName) }
      : { mode: 'full' };

    const parse = (raw: string) =>
      parseReviewOutput(raw, {
        mentionIds: new Set(candidate.mentions.map((m) => m.id)),
        openThreadIds: new Set(candidate.openThreads.map((t) => t.id)),
        knownFindingIds: new Set(candidate.previousSha ? (candidate.known ?? []).map((f) => f.id) : []),
        allowVerified: candidate.canExecute,
      });
    // The scope rules and the dedupe are enforced here, whatever the agent
    // did with the same instructions in its prompt.
    const within = (found: ReviewFinding[]) => {
      const scoped = applyScopeRules(found, scope);

      return { scoped, deduped: dedupeAgainstOpenThreads(scoped.kept, candidate.threadHistory) };
    };
    // One finding before the rest, by the same rules as the output's.
    const confirm = async (raw: Record<string, unknown>) => {
      const { output, dropped } = parse(JSON.stringify({ findings: [raw] }));
      if (dropped[0]) throw new ActionRefused(dropped[0].reason);

      const finding = within(output.findings).deduped.kept[0];
      if (!finding || finding.origin?.kind === 'preexisting') return { shown: false };

      return { shown: await show!(finding) };
    };

    const agentStart = Date.now();
    await runAgentTask(
      reviewTask({
        type: 'review-pr',
        decide: candidate.own ? 'agent' : 'person',
        prNumber: candidate.prNumber,
        ...(candidate.staged ? { staged: true, ...(candidate.run ? { run: candidate.run } : {}), ...(candidate.onPr ? { onPr: candidate.onPr } : {}) } : {}),
        headRefName: candidate.headRefName,
        headSha: candidate.headSha,
        baseRefName: candidate.baseRefName,
        threadHistory: candidate.threadHistory,
        mentions: candidate.mentions,
        canExecute: candidate.canExecute,
        ...(show ? { confirm } : {}),
        ...askedOf(candidate),
        ...(candidate.focus ? { focus: candidate.focus } : {}),
        ...(candidate.byRonin ? { byRonin: true } : {}),
        ...(candidate.previousSha && candidate.known?.length ? { known: candidate.known } : {}),
        criteria,
        diff,
        outputPath,
        agentsPath,
        scope:
          scope.mode === 'incremental'
            ? { mode: 'incremental', previousSha: candidate.previousSha!, changedLines: formatChangedLines(scope.changed) }
            : { mode: 'full' },
      }),
    );

    const agentMs = Date.now() - agentStart;

    let raw: string;
    try {
      raw = await host().fs.readFile(outputPath, 'utf8');
    } catch {
      throw new Error(`external-review no escribió ${outputPath}`);
    }
    const { output, dropped } = parse(raw);
    for (const d of dropped)
      log.info(`external-review pull request #${candidate.prNumber}: descartado (${d.index >= 0 ? `hallazgo ${d.index}` : 'entrada'}): ${d.reason}`);

    const { scoped, deduped } = within(output.findings);
    for (const d of scoped.dropped) log.info(`external-review pull request #${candidate.prNumber}: descartado por alcance (${d.reason}): ${d.finding.title}`);
    for (const d of deduped.dropped)
      log.info(`external-review pull request #${candidate.prNumber}: descartado, repite el thread ${d.threadId}: ${d.finding.title}`);
    return {
      criteria,
      scope,
      output,
      findings: deduped.kept,
      dropped,
      droppedByScope: scoped.dropped,
      droppedAsDuplicate: deduped.dropped,
      prepMs: agentStart - start,
      agentMs,
      agentStart,
    };
  } finally {
    await host()
      .fs.rm(outputDir, { recursive: true, force: true })
      .catch(() => {});
  }
}

// The review rendered as GitHub would have shown it, to a file
// (scripts/review-dry-run.ts): since #1244 nothing is published, and the
// review's findings go to ronin (analyze.ts).
export async function runExternalReview(candidate: ReviewCandidate, opts: RunExternalReviewOptions): Promise<void> {
  const { criteria, scope, output, findings: kept, dropped, droppedByScope, droppedAsDuplicate, prepMs, agentMs, agentStart } = await reviewPr(candidate);
  // What was already there before the PR isn't its to fix: not published.
  // The minor ones go in one collapsed list in the review body, without a
  // comment or a thread of their own.
  const findings = kept.filter((f) => f.origin?.kind !== 'preexisting');
  const preexisting = kept.length - findings.length;
  const minor = findings.filter((f) => f.severity === 'minor');
  const published = findings.filter((f) => f.severity !== 'minor');

  const placed = placeFindings(published, await commentableLines(candidate.headSha, candidate.baseRefName));
  const repo = activeRepo().productRepo;
  const ctx: RenderContext = {
    repo,
    headSha: candidate.headSha,
    criteriaHash: criteria.blobHash,
    mode: scope.mode,
    ...(scope.mode === 'incremental' ? { scopeOf: (f: ReviewFinding) => (isOnChangedCode(f, scope.changed) ? 'changed' : 'reviewed') } : {}),
  };
  const resolvedIds = new Set(output.resolveThreads.map((r) => r.threadId));
  const prUrl = githubWeb(`${repo}/pull/${candidate.prNumber}`);

  const summary = renderReviewSummary({ ...placed, minor }, ctx);
  const closing = published.length > 0 ? '' : renderClosing(closingState(candidate.openThreads, resolvedIds, prUrl));
  const body = [reviewMarker(ctx), [closing, summary].filter(Boolean).join('\n\n')].join('\n');
  const comments = placed.inline.map((f) => ({
    path: f.path,
    line: f.line,
    ...(f.startLine != null ? { startLine: f.startLine } : {}),
    body: renderFindingComment(f, ctx),
  }));
  const replies = output.mentionReplies.map((r) => ({ ...r, body: neutralizeMentions(r.body) }));

  log.metric('external_review_published', {
    prNumber: candidate.prNumber,
    mode: scope.mode,
    findings: findings.length,
    inline: placed.inline.length,
    outOfDiff: placed.outOfDiff.length,
    minor: minor.length,
    preexisting,
    dropped: dropped.length,
    droppedByScope: droppedByScope.length,
    droppedAsDuplicate: droppedAsDuplicate.length,
    resolved: resolvedIds.size,
    // Where the time went: preparing (git, criteria) vs. the agent run vs.
    // validating and rendering up to here. Publishing is not included.
    prepMs,
    agentMs,
    postAgentMs: Date.now() - agentStart - agentMs,
  });

  await writeDryRun(opts.dryRun.outFile, {
    candidate,
    scope,
    body,
    comments,
    placed,
    minor,
    resolveThreads: output.resolveThreads,
    replies,
    dropped,
    droppedByScope: [
      ...droppedByScope.map((d) => `${d.finding.title} — ${d.reason}`),
      ...droppedAsDuplicate.map((d) => `${d.finding.title} — repite el thread ${d.threadId}`),
    ],
  });
}

async function writeDryRun(
  outFile: string,
  data: {
    candidate: ReviewCandidate;
    scope: ReviewMode;
    body: string;
    comments: Array<{ path: string; line: number; startLine?: number; body: string }>;
    placed: { inline: ReviewFinding[]; outOfDiff: ReviewFinding[] };
    minor: ReviewFinding[];
    resolveThreads: Array<{ threadId: string; reason: string }>;
    replies: Array<{ commentId: number; body: string }>;
    dropped: Array<{ index: number; reason: string }>;
    droppedByScope: string[];
  },
): Promise<void> {
  const sections = [
    `# Dry-run: PR #${data.candidate.prNumber} @ ${data.candidate.headSha.slice(0, 7)}`,
    '',
    data.scope.mode === 'incremental'
      ? `- Modo: incremental desde \`${data.candidate.previousSha?.slice(0, 7)}\` (${[...data.scope.changed.values()].reduce((n, l) => n + l.size, 0)} líneas cambiadas en ${data.scope.changed.size} archivos)`
      : '- Modo: completo',
    `- Hallazgos: ${data.placed.inline.length + data.placed.outOfDiff.length} (${data.placed.inline.length} inline, ${data.placed.outOfDiff.length} fuera del diff) y ${data.minor.length} menores, en la lista plegada`,
    `- Descartados por validación: ${data.dropped.length}`,
    ...data.dropped.map((d) => `  - ${d.index >= 0 ? `hallazgo ${d.index}` : 'entrada'}: ${d.reason}`),
    `- Descartados por alcance o por repetir un thread: ${data.droppedByScope.length}`,
    ...data.droppedByScope.map((d) => `  - ${d}`),
    `- Threads a resolver: ${data.resolveThreads.length}`,
    ...data.resolveThreads.map((r) => `  - ${r.threadId}: ${r.reason}`),
    '',
    '## Cuerpo de la review',
    '',
    data.body,
    '',
    ...data.comments.flatMap((c) => ['', `## Comentario en \`${c.path}:${c.startLine != null ? `${c.startLine}-` : ''}${c.line}\``, '', c.body]),
    ...data.replies.flatMap((r) => ['', `## Respuesta a la mención ${r.commentId}`, '', r.body]),
  ];
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, `${sections.join('\n')}\n`);
}
