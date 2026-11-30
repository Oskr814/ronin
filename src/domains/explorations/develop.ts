import { join } from 'node:path';
import { isProcessed } from '@platform/state/processed-comments.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { PullRequestStatus } from '@platform/github/github.js';
import { replyToAsker } from '@platform/commands/mentions.js';
import { host } from '@platform/host/host.js';
import { findingFileName, issueRef, loadMemory, memoryDirFor, parseFinding, serializeFinding } from './memory.js';
import type { IssueId, FichaComment } from './types.js';
import {
  commitAndPush,
  ensureBatchWorktree,
  ensureFindingIssue,
  explorationBranch,
  findingIssueKey,
  findingIssuesOnGithub,
  upsertExplorationPr,
} from './pr.js';
import { readBranchFile } from './review.js';
import { developCommitChange } from './commit-changes.js';
import { askerOf, clean, developRequest, doneWith, FINDING_PATH_RE, isBot, isCommand } from './comments.js';

// Sends the findings asked for to development before the PR is approved
// (#379): each one gets its own issue now, assigned to ronin, with the key
// approveAndMerge looks for, so approving the PR later opens no second one.
// `write`: whether the branch can be written — not while a run of the repo
// is on it. Then the issue goes out anyway, and the finding is marked
// approved (and the comment done) once the run is over.
export async function developNow(pr: PullRequestStatus, batch: string, comments: FichaComment[], write: boolean): Promise<void> {
  const asks: Array<{ c: FichaComment; app: string; id: string; context: string }> = [];
  for (const c of comments) {
    if (isBot(c.authorLogin) || !c.authorLogin || c.inReplyToId) continue;
    const match = c.path.match(FINDING_PATH_RE);
    const context = developRequest(c.body);
    if (!match || context === null || (!isCommand(c) && (await isProcessed({ ...c, kind: 'review' })))) continue;
    asks.push({ c, app: match[1], id: match[2], context });
  }
  if (asks.length === 0) return;
  const existing = await findingIssuesOnGithub();
  const base = (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
  const batchDir = write ? await ensureBatchWorktree(batch) : undefined;
  const developed: Array<{ id: string; titulo: string; issue: IssueId; commentId: number; c: FichaComment }> = [];
  const done: FichaComment[] = [];
  const reply = (c: FichaComment, body: string) =>
    replyToAsker(pr.number, askerOf(c), body).catch((error) => log.error(`exploración: no se pudo responder el comentario ${c.id}`, error));
  for (const { c, app, id, context } of asks) {
    // From the checkout when it can be written, and from the PR's branch otherwise.
    let path: string | undefined;
    let raw: string | null = null;
    if (batchDir) {
      const memoryDir = memoryDirFor(batchDir, app);
      const meta = (await loadMemory(memoryDir)).findings.find((f) => f.id === id);
      path = meta ? join(memoryDir, 'findings', findingFileName(meta)) : undefined;
      raw = path ? await host().fs.readFile(path, 'utf8') : null;
    } else {
      raw = await readBranchFile(activeRepo(), pr.headRefName, c.path);
    }
    if (!raw) {
      if (batchDir) {
        await reply(c, `No encuentro la ficha ${id} en este pull request: no la mandé a desarrollar.`);
        done.push(c);
      }
      continue;
    }
    const finding = parseFinding(raw);
    if (finding.estado === 'rechazado' || finding.issue) {
      await reply(
        c,
        finding.issue
          ? `${id} ya tiene su issue: ${issueRef(finding.issue)}.`
          : `${id} está rechazada: no la mandé a desarrollar. Si igual hace falta, pide un issue aparte.`,
      );
      done.push(c);
      continue;
    }
    const note = [
      `Se mandó a desarrollar desde el pull request de exploración #${pr.number}, antes de aprobarlo, a pedido de ${c.authorLogin}.`,
      ...(context ? ['', `Contexto: ${clean(context)}`] : []),
    ].join('\n');
    const issue = await ensureFindingIssue(app, finding, `https://github.com/${activeRepo().productRepo}/blob/${base}/${c.path}`, { existing, note });
    if (issue.created) {
      if (existing && typeof issue.issue === 'number') existing.push({ number: issue.issue, body: findingIssueKey(app, id) });
      await reply(
        c,
        `Abrí ${issueRef(issue.issue)} y me lo asigné: lo empiezo en el próximo tick. Al aprobar el pull request, esta ficha no abre otro.${batchDir ? '' : ' La ficha queda aprobada cuando termine la exploración que está corriendo.'}`,
      );
    }
    if (!batchDir || !path) continue;
    await host().fs.writeFile(
      path,
      serializeFinding({ ...finding, estado: 'aprobado', issue: issue.issue, revisor: c.authorLogin, revisado: new Date().toISOString() }),
    );
    developed.push({ id, titulo: finding.titulo, issue: issue.issue, commentId: c.id, c });
  }
  if (batchDir && developed.length > 0 && (await commitAndPush(batchDir, explorationBranch(batch), developCommitChange(pr.number, developed)))) {
    await upsertExplorationPr(batch, batchDir);
  }
  for (const c of [...done, ...developed.map((d) => d.c)]) await doneWith(c).catch(() => {});
  if (developed.length > 0)
    log.info(`exploración: pull request #${pr.number}, mandadas a desarrollar: ${developed.map((d) => `${d.id} (${issueRef(d.issue)})`).join(', ')}`);
}
