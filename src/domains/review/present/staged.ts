import { join } from 'node:path';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { isQuotaWait } from '@platform/quotas/gate.js';
import { markStagedPresentation, type StagedChange } from '@domains/model/staged.js';
import { lineTextIn } from '../findings/anchor.js';
import { saveFindings } from '../findings/store.js';
import { leftBy } from '../companion/follow-up.js';
import { presentText } from '../companion/prompts.js';
import { numberedDiff } from './diff.js';
import { parseLight } from './light.js';
import { branchFilesAt } from './local-files.js';
import { finishPresentation, requestPresentation } from './store.js';
import type { Finding, Presentation } from './types.js';

// The presentation of a change ronin staged (#1220), made before it's
// published: so its pull request opens with it, findings and all, and
// nobody opens it to an analysis still on its way. As ronin's own PR's
// (own.ts), from the session that wrote the code, a copy of it, but in a
// run of its own in the branch's workshop, reading the diff from ronin's
// repo, since GitHub doesn't have the commit yet. Kept with the change, and
// saved under the PR once it's open (keepStagedPresentation).

// Without quota it throws, and the change waits for it; any other failure
// is kept, and the PR is presented once open, as before.
export async function presentStaged(issue: { number: number | null; key: string; workId?: string }, staged: StagedChange): Promise<void> {
  const outputDir = join(activeRepo().worktreeBasePath, 'staged-present-out', staged.sha);
  try {
    const files = await branchFilesAt(staged.base, staged.sha);
    await host().fs.rm(outputDir, { recursive: true, force: true });
    await host().fs.mkdir(outputDir, { recursive: true });
    const reply = await runAgentTask({
      type: 'pr-question',
      ...(issue.number !== null ? { issueNumber: issue.number } : {}),
      ...(issue.workId ? { workId: issue.workId } : {}),
      workKey: issue.key,
      // Of its part (#1220): the tablero says which one ronin is presenting.
      sliceIndex: staged.position - 1,
      prepare: async () => ({
        branch: staged.branch,
        checkout: { kind: 'pr-branch' },
        // It only reads; a copy of the session, so the next run on the branch goes on from the one that wrote it.
        sealed: { outputDir },
        forkSession: true,
        prompt: [
          `Eres ronin, en la rama "${staged.branch}" de ${activeRepo().productRepo}, que escribiste tú y que ronin todavía no publicó: su pull request se abre después de esto, con lo que respondas, para quien lo va a revisar.`,
          presentText({ headSha: staged.sha, cloneAt: staged.sha, files, diff: numberedDiff(files), resumed: true, findings: false }),
        ].join('\n\n'),
      }),
    });
    // Its findings are the internal review's (#1244), already on this commit.
    const made = { ...parseLight(reply, files), findings: reviewFindingsOf(staged) };
    if (made.dropped.length) log.info(`presentación de ${staged.branch}: dejó fuera ${made.dropped.join('; ')}`);
    await markStagedPresentation(getDb(), staged.taskId, { data: made });
  } catch (error) {
    if (isQuotaWait(error)) throw error;

    log.error(`presentación de ${staged.branch} antes de publicarla`, error);
    await markStagedPresentation(getDb(), staged.taskId, { error: (error as Error).message.split('\n')[0]!.slice(0, 300) });
  } finally {
    await host()
      .fs.rm(outputDir, { recursive: true, force: true })
      .catch(() => {});
  }
}

const reviewFindingsOf = (staged: Pick<StagedChange, 'review'>): Finding[] => (staged.review?.findings ?? []) as Finding[];

// Without a presentation (it failed): what its internal review left open, under its PR all the same.
export async function keepStagedFindings(pr: number, staged: Pick<StagedChange, 'base' | 'sha' | 'review'>): Promise<void> {
  const findings = reviewFindingsOf(staged);
  if (!findings.length) return;

  const files = await branchFilesAt(staged.base, staged.sha, [...new Set(findings.map((f) => f.path))]);
  await saveFindings(getDb(), { repo: activeRepo().productRepo, pr, headSha: staged.sha, origin: 'run', findings, lineText: lineTextIn(files) });
}

// Once its PR is open: the presentation of its head, and its findings on
// their lines, as the companion leaves them.
export async function keepStagedPresentation(pr: number, staged: Pick<StagedChange, 'base' | 'sha'>, data: Presentation): Promise<void> {
  const db = getDb();
  const repo = activeRepo().productRepo;
  const key = { repo, pr, headSha: staged.sha };
  await requestPresentation(db, { ...key, by: config.githubLogin || 'ronin', source: 'run', again: true });
  const files = await branchFilesAt(staged.base, staged.sha);
  const saved = await saveFindings(db, { ...key, origin: 'run', findings: data.findings, lineText: lineTextIn(files) });
  await finishPresentation(db, key, { data: { ...data, ...leftBy(data.findings, saved.ids) }, source: 'run' });
  log.info(`${repo}#${pr}: abre con su presentación (${data.findings.length} hallazgos)`);
}
