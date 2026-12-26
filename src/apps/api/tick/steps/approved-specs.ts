// A spec approved in ronin (#1141): its work starts here, as a merged
// spec's pull request's did (specs.ts), with the spec read from the
// workspace's specs git, where it stays fixed.
import type { Db } from '@platform/db/db.js';
import { getDb } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { withWorkAgent } from '@platform/agents/work-run.js';
import { log } from '@platform/logger.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { isCancelled } from '@platform/agents/errors.js';
import { isQuotaWait, logQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import type { TrackingIssue } from '@domains/model/types.js';
import { modelWrites } from '@domains/model/writes.js';
import { adoptRepoIssue } from '@domains/model/tracker-work.js';
import { readRepoIssue, setRepoIssueBody } from '@domains/model/repo-issues.js';
import { branchIdOf } from '@domains/model/stack.js';
import { githubTaskIssue } from '@domains/develop/slices/prompts.js';
import type { TaskIssue } from '@domains/develop/slices/types.js';
import { approvedFiles, approvedSpecText, approvedWaiting, setPlanState, type ApprovedFile } from '@domains/spec/approve.js';
import { conversationUrl, workTargetOf } from '@domains/spec/milestones.js';
import type { SpecSession } from '@domains/spec/store.js';
import { claim, issueUrl, setState, targetOf, taskIssueOf } from '../work.js';
import { runPlan } from './specs.js';
import type { PlacedSpec } from '@platform/integrations/contract/issues.js';
import { specText } from '@platform/integrations/contract/spec-text.js';

export async function startApprovedSpecs(): Promise<TrackingIssue[]> {
  const db = getDb();
  const waiting = await approvedWaiting(db, activeRepo().productRepo);

  const started: TrackingIssue[] = [];
  for (const session of waiting) {
    // Without its agent's quota it waits as it is, approved, and starts once the plan can run.
    if (await withWorkAgent(session.workId ? { workId: session.workId } : {}, () => quotaWait())) continue;

    try {
      const files = await approvedFiles(session);
      if (!files.length) throw new Error('el spec aprobado no tiene archivos en el repositorio de specs');
      const title = titleOf(files) ?? session.issueKey;
      const task = await trackApproved(db, session, files, title);
      // Before anything can start: a fix tried before the spec left its
      // task, and the planner would take it for the whole work (#1138).
      await modelWrites().awaitPlan(task.target);
      await setState(task.target, 'in-progress');
      await claim(task.target);
      // A delegated issue that waited for an answer and became a spec: the spec answers it.
      await modelWrites().unblock(task.target, null);
      // From here a plan cut half-way runs again from the planner (plan-issue.ts), with the same spec.
      await setPlanState(db, session.id, 'started');
      await runPlan(task, [], files);
      if (task.number !== null) started.push({ number: task.number, title: `[spec] ${title}`, url: issueUrl(task.number), direct: false, attempts: 0 });
    } catch (error) {
      if (isQuotaWait(error)) {
        logQuotaWait(`spec ${session.issueKey}`, error);
        continue;
      }
      // Cancelled (#1192): the planner runs the plan again once it's resumed.
      if (isCancelled(error)) continue;

      log.error(`spec ${session.issueKey}: no se pudo empezar su trabajo`, error);
      await notifyBlocker({
        issueUrl: conversationUrl(session) ?? session.issueKey,
        reason: `No se pudo empezar el trabajo del spec aprobado: ${(error as Error).message}`,
        cause: 'exception',
      });
      await setPlanState(db, session.id, 'blocked').catch(() => {});
    }
  }

  return started;
}

// What the project's one-line summary says: the first paragraph of «Lo que
// se busca», or of the spec's first section, never the lines before it.
function summaryOf(files: ApprovedFile[]): string {
  const text = files.find((f) => f.path === 'spec.md')?.content ?? '';
  const sections = text.split(/^##\s+/m).slice(1);
  const section = sections.find((s) => /^lo que se busca/i.test(s)) ?? sections[0] ?? '';
  const paragraph = section
    .split(/\n\s*\n/)
    .slice(1)
    .find((p) => p.trim() && !/^\s*#/.test(p));

  return paragraph?.replace(/\s+/g, ' ').trim() ?? '';
}

const titleOf = (files: ApprovedFile[]) => /^#\s+(.+)$/m.exec(files.find((f) => f.path === 'spec.md')?.content ?? '')?.[1]?.trim();

// The issue the work goes on: the one the spec came from, where the
// tracker leaves the spec (#1141). In GitHub's, it's the parent of its
// parts, with the spec at the end of its text; in Linear's, it goes into
// the spec's project; in JIRA's, the spec's in the epic of its parts. Its
// description stays as the person wrote it, with the link to the spec.
async function trackApproved(db: Db, session: SpecSession, files: ApprovedFile[], title: string): Promise<TaskIssue> {
  const link = conversationUrl(session) ?? '';
  const links = link ? `- [El spec aprobado](${link})` : '';
  const spec: PlacedSpec = { title, summary: summaryOf(files), link, files };
  if (session.issueNumber !== null) {
    const body = (await readRepoIssue(session.issueNumber)).body.trimEnd();
    const text = specText(spec);
    // By the link when there's one: its label has changed (#1347).
    const placed = body.includes(link ? `(${link})` : text.split('\n')[0]!);
    if (text && !placed) await setRepoIssueBody(session.issueNumber, `${body ? `${body}\n\n` : ''}## Spec\n\n${text}\n`);
    await adoptRepoIssue(db, activeRepo().productRepo, session.issueNumber, { origin: 'spec', by: session.approvedBy });

    return githubTaskIssue(session.issueNumber);
  }

  const target = await workTargetOf(db, session);
  if (target === null || typeof target === 'number') throw new Error(`${session.issueKey} no está en el modelo: no se sabe dónde va su trabajo`);
  if (links) await modelWrites().addSpecLinks(target, links, { spec, key: `spec:${session.id}` });

  return { number: null, target, branch: branchIdOf(session.issueKey), key: session.issueKey, ...(session.workId ? { workId: session.workId } : {}) };
}

// What was asked, for the review of a part: the part as its plan left it
// (#1355), by its number or its pull request, and the spec.md of its spec
// approved in ronin (#1141): nothing when its spec, if any, is in the repo.
export async function askedOfPart(
  issue: TrackingIssue,
  at: { position: number } | { pr: number },
): Promise<{ part?: { title: string; body: string }; spec?: ApprovedFile[] }> {
  const [spec, slices] = await Promise.all([
    approvedSpecText(activeRepo().productRepo, String(taskIssueOf(issue).branch)),
    issue.direct ? [] : modelWrites().slices(targetOf(issue)),
  ]);
  const slice = slices.find((s) => ('pr' in at ? s.prNumber === at.pr : s.index === at.position - 1));

  return { ...(slice?.detail ? { part: { title: slice.title, body: slice.detail.body } } : {}), ...(spec.length ? { spec } : {}) };
}
