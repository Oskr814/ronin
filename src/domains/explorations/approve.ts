import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { getDiscussion, mergePullRequest, type PullRequestStatus } from '@platform/github/github.js';
import { getDb } from '@platform/db/db.js';
import { findingFileName, issueRef, loadMemory, memoryDirFor } from './memory.js';
import type { IssueId } from './types.js';
import { appsWithMemory, approveFindings, commitAndPush, ensureBatchWorktree, explorationBranch, openFindingIssues, upsertExplorationPr } from './pr.js';
import { closeExplorationIssue, commentOnExplorationIssue } from './tracker.js';
import { listDecisions, markApplied } from './decisions.js';
import { approveCommitChange } from './commit-changes.js';
import { isBot } from './comments.js';
import { rejectFinding, renderRejectedIssueClose } from './feedback.js';

// Accepting the PR: its findings still standing are marked approved and get
// their issue, committed to the PR so the base keeps both, and only then
// does the PR merge — mergePullRequest checks again that it's still
// approved. A retry after a failed merge has nothing left to mark and
// doesn't open a second issue (openFindingIssues looks for it first).
export async function approveAndMerge(pr: PullRequestStatus, batch: string): Promise<void> {
  const batchDir = await ensureBatchWorktree(batch);
  // The issues link to the finding on the base, where it lands with the merge.
  const base = (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
  const approved: Array<{ id: string; titulo: string }> = [];
  // Who approved the PR: the findings' reviewers.
  const revisor = await getDiscussion('pr', pr.number)
    .then(
      (d) =>
        (d.decisions ?? [])
          .filter((x) => x.state === 'APPROVED' && !isBot(x.author))
          .map((x) => x.author)
          .join(', ') || undefined,
    )
    .catch(() => undefined);
  // Approved now, by the issue whose request they came from (#376).
  const byOrigin = new Map<IssueId, Array<{ id: string; titulo: string; issue?: IssueId }>>();
  // What the team rejected from the tablero (#446), written first: the
  // rest is approved.
  const db = getDb();
  const repo = activeRepo().productRepo;
  const decided = db ? (await listDecisions(db, repo, pr.number)).filter((d) => !d.applied) : [];
  const rejected: Array<{ id: string; titulo: string; motivo: string; issue?: IssueId }> = [];
  for (const app of await appsWithMemory(batchDir)) {
    const memoryDir = memoryDirFor(batchDir, app);
    const metas = (await loadMemory(memoryDir)).findings;
    for (const d of decided.filter((x) => x.decision === 'rechazar' && x.ficha.startsWith(`${app}/`))) {
      const id = d.ficha.slice(app.length + 1);
      const meta = metas.find((f) => f.id === id && f.estado === 'propuesto');
      if (!meta) continue;
      const motivo = (d.reason ?? '').trim().slice(0, 300) || 'Rechazada en la revisión.';
      const finding = await rejectFinding(
        memoryDir,
        join(memoryDir, 'findings', findingFileName(meta)),
        id,
        motivo,
        { revisor: d.by, revisado: d.at },
        pr.number,
      );
      rejected.push({ id, titulo: finding.titulo, motivo, ...(finding.issue ? { issue: finding.issue } : {}) });
    }
    const ids = await approveFindings(memoryDir, () => true, revisor);
    await openFindingIssues(app, memoryDir, batchDir, base, (f) => f.estado === 'aprobado');
    const { findings } = await loadMemory(memoryDir);
    approved.push(...ids.map((id) => ({ id, titulo: findings.find((f) => f.id === id)?.titulo ?? id })));
    for (const f of findings.filter((x) => ids.includes(x.id) && x.origen)) {
      byOrigin.set(f.origen!, [...(byOrigin.get(f.origen!) ?? []), { id: f.id, titulo: f.titulo, ...(f.issue ? { issue: f.issue } : {}) }]);
    }
  }
  if (approved.length > 0) log.info(`exploración: pull request #${pr.number} aprobado, fichas aprobadas: ${approved.map((a) => a.id).join(', ')}`);
  if (rejected.length > 0) log.info(`exploración: pull request #${pr.number}, rechazadas desde el tablero: ${rejected.map((r) => r.id).join(', ')}`);
  if (await commitAndPush(batchDir, explorationBranch(batch), approveCommitChange(pr.number, approved, rejected))) await upsertExplorationPr(batch, batchDir);
  if (db)
    await markApplied(
      db,
      repo,
      pr.number,
      decided.map((d) => d.ficha),
    ).catch((error) => log.error(`exploración: no se pudieron marcar como escritas las decisiones del pull request #${pr.number}`, error));
  for (const r of rejected.filter((x) => x.issue)) {
    await closeExplorationIssue(r.issue!, renderRejectedIssueClose(r.id, pr.number, r.motivo)).catch((error) =>
      log.error(`exploración: no se pudo cerrar el issue ${issueRef(r.issue!)} de ${r.id}, rechazada`, error),
    );
  }
  await mergePullRequest(pr.number);
  log.info(`exploración: pull request #${pr.number} mergeado`);
  for (const [issue, findings] of byOrigin) {
    await commentOnExplorationIssue(issue, renderOriginReply(pr.number, findings)).catch((error) =>
      log.error(`exploración: no se pudo avisar en ${issueRef(issue)} lo aprobado del pull request #${pr.number}`, error),
    );
  }
}

// What the issue a focused run came from (#376) is told once the
// exploration PR is approved: which of its proposals stood, and their issues.
export function renderOriginReply(prNumber: number, findings: Array<{ id: string; titulo: string; issue?: IssueId }>): string {
  return [
    `Se aprobó el pull request de exploración #${prNumber}. De lo que se pidió aquí quedaron en pie estas propuestas, cada una con su issue:`,
    '',
    ...findings.map((f) => `- ${f.issue ? issueRef(f.issue) : f.id} ${f.titulo}`),
  ].join('\n');
}
