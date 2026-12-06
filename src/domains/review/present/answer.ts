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
import { getPresentation, presentationSession } from './store.js';
import { resumable } from '@platform/agents/conversation/session.js';
import { withResourceLock } from '@platform/locks/locks.js';
import { SESSION_KIND } from './sessions.js';
import { transcriptOf } from './transcript.js';
import type { AnswerRequest } from './types.js';

// A question about a part of a PR's presentation (#479), answered inside
// its worker (answer-worker.ts) by a short read-only run on the head the
// presentation was made for.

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
    // On a copy of the session that made the presentation (#841), in its
    // checkout: one question at a time per PR, and never while it's being
    // presented again. Without that session, a run of its own.
    const made = await presentationSession(db, q);
    const { kept, dir: sessionDir } = made ? await resumable(SESSION_KIND, q.pr, { session: made }) : { kept: null, dir: '' };
    const ask = async () => {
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
          checkoutDir: join(activeRepo().worktreeBasePath, kept ? `${SESSION_KIND}-${q.pr}` : `present-answer-${q.id}`),
          ...(file ? { diffPath } : {}),
          ...(transcript ? { transcriptPath } : {}),
          outputPath,
          ...(kept ? { conversation: { resume: kept.session, fork: true, dir: sessionDir, onSession: async () => {} } } : {}),
          onRun: (runId) => noteQuestionRun(db, q.id, runId),
        }),
      );
    };
    if (kept) await withResourceLock(`${SESSION_KIND}-${q.pr}`, 'wait', ask);
    else await ask();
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
