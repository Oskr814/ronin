import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { getPrFiles } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { Db } from '@platform/db/db.js';
import { numberedDiff } from './diff.js';
import { answerTask } from './prompts.js';
import { finishQuestion, getQuestion, noteQuestionRun } from './questions.js';
import { getPresentation } from './store.js';
import { transcriptOf } from './transcript.js';

// A question about a part of a PR's presentation (#479), answered inside
// its worker (answer-worker.ts) by a short read-only run on the head the
// presentation was made for.

export interface AnswerRequest {
  repo: string;
  questionId: string;
  // The runs that wrote the PR's code (transcript.ts's codeRuns): none for someone else's PR.
  runIds: string[];
  issueNumber?: number;
}

export const MAX_ANSWER = 3000;

export function parseAnswer(raw: string): string {
  const parsed: unknown = JSON.parse(raw);
  const answer = typeof parsed === 'object' && parsed !== null ? (parsed as { answer?: unknown }).answer : undefined;
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('el agente no dejó una respuesta');
  const text = answer.trim();
  return text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER - 1)}…` : text;
}

// Never throws: a failure leaves the question 'failed', with why.
export async function answerQuestion(db: Db, req: AnswerRequest): Promise<void> {
  const outDir = join(activeRepo().worktreeBasePath, `present-answer-${req.questionId}-out`);
  try {
    const q = await getQuestion(db, req.questionId);
    if (!q || q.status !== 'pending') return;
    const presentation = await getPresentation(db, q);
    const part = presentation?.data?.files.find((f) => f.path === q.path)?.parts[q.part];
    if (!presentation || !part) throw new Error('esa parte ya no está en la presentación');
    await host().fs.rm(outDir, { recursive: true, force: true });
    // Right under the worktrees, not in a folder of its own: the agent's
    // user gets this one (agent-task.ts's handOutput), and couldn't get
    // through a parent only root can open.
    await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
    await host().fs.mkdir(outDir, { mode: 0o700 });
    // The file's diff as the presentation saw it, while the PR is still at that head.
    const files = await getPrFiles(q.pr);
    const file = files.headSha === q.headSha ? files.files.find((f) => f.path === q.path) : undefined;
    const diffPath = join(outDir, 'diff.txt');
    if (file) await host().fs.writeFile(diffPath, numberedDiff([file]), { mode: 0o600 });
    const transcript = presentation.source === 'run' && req.runIds.length ? transcriptOf(req.runIds) : '';
    const transcriptPath = join(outDir, 'transcript.txt');
    if (transcript) await host().fs.writeFile(transcriptPath, transcript, { mode: 0o600 });
    const outputPath = join(outDir, 'answer.json');
    await runAgentTask(
      answerTask({
        type: 'present-answer',
        prNumber: q.pr,
        headSha: q.headSha,
        questionId: q.id,
        source: transcript ? 'run' : 'reading',
        ...(req.issueNumber !== undefined ? { issueNumber: req.issueNumber } : {}),
        path: q.path,
        part,
        question: q.question,
        checkoutDir: join(activeRepo().worktreeBasePath, `present-answer-${q.id}`),
        ...(file ? { diffPath } : {}),
        ...(transcript ? { transcriptPath } : {}),
        outputPath,
        onRun: (runId) => noteQuestionRun(db, q.id, runId),
      }),
    );
    const answer = parseAnswer(
      await host()
        .fs.readFile(outputPath, 'utf8')
        .catch(() => {
          throw new Error('el agente no dejó su respuesta');
        }),
    );
    await finishQuestion(db, q.id, { answer });
    log.info(`presentación pull request #${q.pr}: respondida la pregunta ${q.id}`);
  } catch (error) {
    log.error(`presentación: no se pudo responder la pregunta ${req.questionId}`, error);
    await finishQuestion(db, req.questionId, { error: (error as Error).message.split('\n')[0].slice(0, 300) }).catch((e) =>
      log.error(`presentación: no se pudo guardar la falla de la pregunta ${req.questionId}`, e),
    );
  } finally {
    await host()
      .fs.rm(outDir, { recursive: true, force: true })
      .catch(() => {});
  }
}
