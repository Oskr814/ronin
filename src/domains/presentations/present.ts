import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { getPrFiles, getPrHead } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { Db } from '@platform/db/db.js';
import { numberedDiff } from './diff.js';
import { missingLines, parsePresentation, type Presentation } from './parts.js';
import { presentTask } from './prompts.js';
import { addPresentationRun, finishPresentation, startPresentation, type PresentationSource } from './store.js';
import { transcriptOf } from './transcript.js';

// One PR presented (#479), inside its worker (worker.ts): the diff GitHub
// shows at the asked head, numbered for the agent; the transcript of the
// runs that wrote it, if ronin did; one run of the present-pr skill, checked
// against that diff (parts.ts); and, when its parts leave enough changed
// code unexplained (secondPass), a second run told what's missing. The
// better of the two is kept, whatever its coverage: the tablero marks what's
// still unexplained.

export interface PresentRequest {
  repo: string;
  pr: number;
  headSha: string;
  // The runs that wrote its code (transcript.ts's codeRuns): none for someone else's PR.
  runIds: string[];
  issueNumber?: number;
}

// A second run rewrites the whole presentation: worth it for more than a
// few loose lines, not for one or two, which stay marked in the diff.
export const SECOND_PASS = { lines: 3, share: 0.05 };
export function secondPass(p: Pick<Presentation, 'lines' | 'covered'>): boolean {
  const missing = p.lines - p.covered;
  return missing > SECOND_PASS.lines || (p.lines > 0 && missing / p.lines > SECOND_PASS.share);
}

const better = (a: Presentation, b: Presentation) => (b.covered / Math.max(1, b.lines) > a.covered / Math.max(1, a.lines) ? b : a);

// Never throws: a failure leaves it 'failed', for someone to present again.
export async function presentPr(db: Db, req: PresentRequest): Promise<void> {
  const key = { repo: req.repo, pr: req.pr, headSha: req.headSha };
  const outDir = join(activeRepo().worktreeBasePath, `present-pr-${req.pr}-out`);
  try {
    const transcript = req.runIds.length ? transcriptOf(req.runIds) : '';
    const source: PresentationSource = transcript ? 'run' : 'reading';
    await startPresentation(db, key, source);
    const [files, head] = await Promise.all([getPrFiles(req.pr), getPrHead(req.pr)]);
    if (files.headSha !== req.headSha) throw new Error('llegó un commit nuevo mientras se armaba: vuelve a presentarlo');
    await host().fs.rm(outDir, { recursive: true, force: true });
    // Right under the worktrees, not in a folder of its own: the agent's
    // user gets this one (agent-task.ts's handOutput), and couldn't get
    // through a parent only root can open.
    await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
    await host().fs.mkdir(outDir, { mode: 0o700 });
    const diffPath = join(outDir, 'diff.txt');
    await host().fs.writeFile(diffPath, numberedDiff(files.files), { mode: 0o600 });
    const transcriptPath = join(outDir, 'transcript.txt');
    if (transcript) await host().fs.writeFile(transcriptPath, transcript, { mode: 0o600 });
    const outputPath = join(outDir, 'result.json');
    const task = {
      type: 'present-pr' as const,
      prNumber: req.pr,
      headSha: req.headSha,
      title: head.title,
      body: head.body,
      source,
      ...(req.issueNumber !== undefined ? { issueNumber: req.issueNumber } : {}),
      checkoutDir: join(activeRepo().worktreeBasePath, `present-pr-${req.pr}`),
      diffPath,
      ...(transcript ? { transcriptPath } : {}),
      outputPath,
      onRun: (runId: string) => addPresentationRun(db, key, runId),
    };
    const run = async (previous?: { path: string; missing: string }) => {
      await host().fs.rm(outputPath, { force: true });
      await runAgentTask(presentTask({ ...task, ...(previous ? { previous } : {}) }));
      return parsePresentation(
        await host()
          .fs.readFile(outputPath, 'utf8')
          .catch(() => {
            throw new Error('el agente no dejó su resultado');
          }),
        files.files,
      );
    };
    let presentation = await run();
    if (presentation.dropped.length) log.info(`presentación pull request #${req.pr}: quedaron fuera ${presentation.dropped.join('; ')}`);
    if (secondPass(presentation)) {
      const previousPath = join(outDir, 'previous.json');
      await host().fs.rename(outputPath, previousPath);
      const second = await run({ path: previousPath, missing: missingLines(presentation) }).catch(
        (error) => (log.error(`presentación pull request #${req.pr}: la segunda vuelta falló, queda la primera`, error), presentation),
      );
      presentation = better(presentation, second);
    }
    await finishPresentation(db, key, { data: presentation });
    log.info(`presentación pull request #${req.pr}: ${presentation.covered} de ${presentation.lines} líneas explicadas`);
  } catch (error) {
    log.error(`presentación pull request #${req.pr}: no se pudo armar`, error);
    await finishPresentation(db, key, { error: (error as Error).message.split('\n')[0].slice(0, 300) }).catch((e) =>
      log.error(`presentación pull request #${req.pr}: no se pudo guardar la falla`, e),
    );
  } finally {
    await host()
      .fs.rm(outDir, { recursive: true, force: true })
      .catch(() => {});
  }
}
