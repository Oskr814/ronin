import { markProcessed } from '@platform/state/processed-comments.js';
import { join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { isQuotaWait, logQuotaWait } from '@platform/quotas/gate.js';
import { githubTaskIssue, sliceTask, type TaskIssue } from './prompts.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { commentOnIssue, findOpenPrByHead, type Comment } from '@platform/github/github.js';
import {
  answerTableroMention,
  asIssueCommand,
  claimTableroMentions,
  isTableroMention,
  replyToAsker,
  releaseTableroMentions,
  settleTableroMention,
} from '@platform/commands/mentions.js';
import { renderHtmlToPng } from '../product-app/index.js';
import { evidenceUrl, publishEvidence } from '../product-app/index.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { branchIdOf, specBranch, type BranchId } from './stack.js';
import { waitingWorkCommands, type Command } from '@platform/commands/store.js';
import { config } from '@platform/config/config.js';
import type { SpecCandidate } from '../commands/index.js';
import { host } from '@platform/host/host.js';
import { getDb } from '@platform/db/db.js';
import { adoptRepoIssue } from '../model/tracker-work.js';

// /spec — docs/DESIGN.md §11.10, stage 5: from a raw request (or an
// exploration proposal) to a draft spec PR assigned to ronin. The human
// edits it there and marks it ready when it should start: from then on it
// is an ordinary spec PR (discoverAssignedSpecs in tick.ts). If the agent
// lacks something essential it asks on the issue and the team gets an
// email; once it's answered there, someone asks for the /spec again.

export function specNeedsInfo(result: string): boolean {
  return /RONIN_STATUS:\s*needs-info/i.test(result);
}

// The mockup the agent drew, as a PNG in the evidence branch (the same one
// the exploration's screenshots go to), so the spec PR can show it.
export async function publishMockup(issue: BranchId, htmlPath: string, outDir: string): Promise<string> {
  const png = join(outDir, 'mockup.png');
  await renderHtmlToPng(htmlPath, png, { width: 1440, height: 900 });
  const path = `specs/${issue}/mockup-${Date.now()}.png`;
  const sha = await publishEvidence(activeRepo().productRepoPath, [{ src: png, path }], `mockup del spec ${typeof issue === 'number' ? `#${issue}` : issue}`);
  return evidenceUrl(sha, path);
}

// The issue as a work in the model, origin spec if it wasn't there (#501,
// B7b): its spec PR is then the work's change. If it can't be (no base,
// another tracker, GitHub not answering), the PR opens as before.
async function specWork(issueNumber: number, by: string | null): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    return await adoptRepoIssue(db, activeRepo().productRepo, issueNumber, { origin: 'spec', by });
  } catch (error) {
    log.error(`spec #${issueNumber}: no se pudo tener el issue en el modelo; el pull request se abre como antes`, error);
    return false;
  }
}

// A /spec to write: on one of the repo's GitHub issues, or on a work of
// another tracker asked from the tablero (#501, B7c), which the model
// already has.
export interface SpecRequest {
  issue: TaskIssue;
  // The issue's page, for the team's notice when the agent asks something.
  url: string;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export async function processSpecCandidate(candidate: SpecCandidate): Promise<void> {
  const { issueNumber, ...rest } = candidate;
  await processSpec({ ...rest, issue: githubTaskIssue(issueNumber), url: `https://github.com/${activeRepo().productRepo}/issues/${issueNumber}` });
}

export async function processSpec(spec: SpecRequest): Promise<void> {
  // One asked from the tablero (#446) is taken here: another process may have it.
  const trigger = await claimTableroMentions(spec.trigger);
  if (!trigger.length) return;
  const { issue } = spec;
  const named = issue.number !== null ? `issue #${issue.number}` : issue.key;
  let failed: string | undefined;
  // Without quota it isn't answered: it waits as asked, and a later pass
  // takes it again (#508).
  let waiting = false;
  const outDir = join(activeRepo().worktreeBasePath, 'spec-out', String(issue.branch));
  await host().fs.rm(outDir, { recursive: true, force: true });
  await host().fs.mkdir(outDir, { recursive: true });
  try {
    const inModel = issue.number === null || (await specWork(issue.number, trigger[0]?.authorLogin ?? null));
    const result = await runAgentTask(
      sliceTask({
        type: 'write-spec',
        issue,
        inModel,
        appName: spec.appName,
        ...(spec.instruction ? { instruction: spec.instruction } : {}),
        trigger,
        outDir,
      }),
    );
    if (specNeedsInfo(result)) {
      await notifyBlocker({
        issueUrl: spec.url,
        reason: 'ronin necesita información para escribir el spec',
        excerpt: 'Lo que falta está en el issue: respóndelo ahí y vuelve a pedir el /spec.',
      });
      return;
    }
    const mockup = join(outDir, 'mockup.html');
    const pr = await findOpenPrByHead(specBranch(issue.branch));
    if (pr && (await host().fs.exists(mockup))) {
      const url = await publishMockup(issue.branch, mockup, outDir).catch((error: unknown) => {
        log.error(`spec de ${named}: no se pudo publicar el mockup`, error);
        return undefined;
      });
      if (url) await commentOnIssue(pr.number, `Mockup de la propuesta:\n\n<img src="${url}" alt="Mockup del spec" width="720">`);
    }
  } catch (error) {
    if (isQuotaWait(error)) {
      waiting = true;
      logQuotaWait(`spec ${named}`, error);
      return;
    }
    log.error(`spec falló para ${named}`, error);
    const first = trigger[0];
    failed = (error as Error).message.split('\n')[0].slice(0, 200);
    const said = `No pude escribir el spec: ${(error as Error).message.split('\n')[0].slice(0, 300)}. El detalle está en el log del runner.`;
    // One asked from the tablero is answered there; on GitHub, on its issue.
    if (first && isTableroMention(first)) await answerTableroMention(first.id, said).catch(() => {});
    else if (first && issue.number !== null) await replyToAsker(issue.number, first, said).catch(() => {});
  } finally {
    // Reacted to on success and failure alike: a /spec that fails is
    // answered, not retried every tick at the cost of another agent run.
    if (waiting) await releaseTableroMentions(trigger.filter(isTableroMention).map((m) => m.id)).catch(() => {});
    else for (const m of trigger) await (isTableroMention(m) ? settleTableroMention(m, failed ? { error: failed } : {}) : markProcessed(m)).catch(() => {});
  }
}

// The /spec asked from the tablero on the repo's works of another tracker
// (#501, B7c): one per work, with every command waiting on it as what
// asked. A work the model no longer has is skipped.
export async function findWorkSpecs(repo: string): Promise<SpecRequest[]> {
  const db = getDb();
  if (!db) return [];
  const commands = await waitingWorkCommands(db, repo, ['spec']);
  const byWork = new Map<string, Command[]>();
  for (const c of commands) byWork.set(c.workId!, [...(byWork.get(c.workId!) ?? []), c]);

  const specs: SpecRequest[] = [];
  for (const [workId, asked] of byWork) {
    const row = await db
      .selectFrom('works')
      .innerJoin('external_refs', (join) =>
        join.onRef('external_refs.entity_id', '=', 'works.id').on('external_refs.entity_type', '=', 'work').on('external_refs.kind', '=', 'work'),
      )
      .select(['works.key', 'external_refs.connection_id', 'external_refs.external_id', 'external_refs.url'])
      .where('works.id', '=', workId)
      .executeTakeFirst();
    if (!row) {
      log.error(`spec: el trabajo ${workId} ya no está en el modelo; el pedido queda sin hacer`);
      continue;
    }
    const key = row.key ?? row.external_id;
    const first = asked[0]!;
    specs.push({
      issue: { number: null, target: { connectionId: row.connection_id, kind: 'work', id: row.external_id }, branch: branchIdOf(key), key, workId },
      url: row.url ?? '',
      appName: String(first.args.app ?? ''),
      ...(typeof first.args.text === 'string' && first.args.text ? { instruction: first.args.text } : {}),
      trigger: asked.map((c) => asIssueCommand(c, config.githubLogin)),
    });
  }
  return specs;
}
