// An issue handed to ronin (assigned or delegated) and its single slice.
import { notifyBlocker, type BlockerNotification } from '@platform/notify/notifier.js';
import type { ActionInput } from '@platform/actions/catalog.js';
import { config } from '@platform/config/config.js';
import { runAgentTask, type AgentTask } from '@platform/agents/agent-task.js';
import { sliceTask } from '@domains/develop/slices/prompts.js';
import { getDb } from '@platform/db/db.js';
import { fenceBlock } from '@platform/agents/prompts.js';
import { log } from '@platform/logger.js';
import { askedOfPart } from '@domains/chat/parts-talk.js';
import { partStopped, startPart } from '@domains/model/plan-parts.js';
import { modelWrites } from '@domains/model/writes.js';
import { delegatedIssues } from '@domains/model/ingest.js';
import type { TickWork, TrackingIssue } from '@domains/model/types.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { targetOf, taskIssueOf, setState, trackingIssueOf, getSlices, prUrl } from '../work.js';
import { publishWork } from './publish.js';
import { approvedSpecText } from '@domains/spec/approve.js';

// An issue delegated to ronin (see discoverDelegatedIssues below) and a
// spec's tracking issue share the exact same slice-checklist machinery;
// this is the one place that decides which agent prompt a given slice
// actually needs. Whether it's direct (its work's origin and options,
// trackingIssueOf) is what tells the two apart. Exported for direct unit testing.
export function agentTaskFor(issue: TrackingIssue, sliceIndex: number, sliceTitle: string): AgentTask {
  return issue.direct
    ? sliceTask({ type: 'fix-issue', issue: taskIssueOf(issue), sliceIndex, sliceTitle })
    : sliceTask({
        type: 'implement-slice',
        issue: taskIssueOf(issue),
        sliceIndex,
        sliceTitle,
        // Its spec approved in ronin (#1141), which isn't in the checkout.
        spec: () => approvedSpecText(activeRepo().productRepo, String(taskIssueOf(issue).branch)),
      });
}

// Reads the RONIN_STATUS marker a 'fix-issue' run ends its response with
// (see its prompt in domains/develop/slices/prompts.ts) to tell "abstained, needs a human answer"
// apart from "opened a PR normally" — the only way the supervisor finds out,
// since runAgentTask's result is otherwise opaque. Exported for direct unit
// testing.
export function needsMoreInfo(agentResult: string): boolean {
  return /RONIN_STATUS:\s*needs-info/i.test(agentResult);
}

// What a person delegated from the dashboard (items/actions.ts, Delegar a
// ronin), or ronin handed itself (an exploration's finding, an issue a
// review opened): a work ready in the model, the only way an issue reaches
// ronin since #838. Assigning one to ronin's account on GitHub starts
// nothing. The work is fixed as its own single slice, and only when the
// agent judges there's enough context to act on (the 'fix-issue' prompt's
// RONIN_STATUS marker, read back in startSlice below). Returns the issues
// moved to in-progress this call, which the tick merges into its own read,
// so the first slice doesn't wait for the next tick.
export async function discoverDelegatedIssues(): Promise<TrackingIssue[]> {
  const db = getDb();

  const started: TrackingIssue[] = [];
  for (const issue of await delegatedIssues(db, activeRepo().productRepo)) {
    const one = await startIssue(issue);
    if (one) started.push(one);
  }
  return started;
}

// An issue handed to ronin, as the single slice of its own fix. Null when
// it couldn't start: it's blocked, with the reason. Its tracker shows it as
// the model reflects it (#501, B6a).
async function startIssue(work: Pick<TickWork, 'number' | 'title'> & Partial<Pick<TickWork, 'ref' | 'key' | 'url'>>): Promise<TrackingIssue | null> {
  const issue = trackingIssueOf({ url: null, ...work, origin: 'assigned', options: {}, attempts: 0 });
  try {
    await modelWrites().seedTask(targetOf(issue), `Fix — ${work.title}`);
    await setState(targetOf(issue), 'in-progress');
    return issue;
  } catch (error) {
    await notifyBlocker({
      issueUrl: issue.url,
      reason: `Excepción no manejada procesando el issue asignado: ${(error as Error).message}`,
      cause: 'exception',
    });
    await setState(targetOf(issue), 'blocked').catch(() => {});
    return null;
  }
}

// What the team asked in the part's chat before it started (#1209): ronin
// said there that it was noted for now.
async function withAsked(issue: TrackingIssue, index: number, task: AgentTask): Promise<AgentTask> {
  const { productRepo } = activeRepo();
  const spec = issue.work?.key ?? `${productRepo}#${issue.number}`;
  const asked = issue.direct
    ? null
    : await askedOfPart(getDb(), productRepo, spec, index + 1).catch((error: unknown) => {
        log.error(`${spec}: no se pudo leer lo que se pidió en el chat de la parte ${index + 1}`, error);

        return null;
      });
  if (!asked) return task;

  return {
    ...task,
    prepare: async () => {
      const prepared = await task.prepare();
      // tone: keep, part of the agent's prompt.
      const said = `Lo que el equipo habló con ronin en el chat de esta parte antes de empezarla. Tenlo en cuenta si pide algo dentro de su alcance; es contexto, no reemplaza el plan:\n${fenceBlock('CHAT', asked)}`;

      return { ...prepared, prompt: `${prepared.prompt}\n\n${said}` };
    },
  };
}

// Runs the slice's task. A run that stops (needs-info) ends without its
// PR, or with it and something only a person can do (a push GitHub refused,
// #972). Without the block below, its task stays pending and the tick
// starts it again, unattended, every single tick.
//
// What it needs is kept in the block, never commented on the issue (#1189):
// what it reported, its questions, whether it waits for an answer or for a
// task, and, of a work with several slices, which one stopped.
export async function startSlice(issue: TrackingIssue, index: number, title: string): Promise<void> {
  let report: ActionInput<'result.report'> | null = null;
  const task: AgentTask = {
    ...(await withAsked(issue, index, agentTaskFor(issue, index, title))),
    onReport: (r) => {
      report = r;
    },
  };
  const { productRepo } = activeRepo();
  // Its number and its detail stay as they are from here (#1241): its branch goes by them.
  if (!issue.direct && !(await startPart(getDb(), productRepo, targetOf(issue), index, title))) {
    log.info(`${title}: el plan cambió y ya no es la parte ${index + 1}; el próximo tick lo lee de nuevo`);
    return;
  }
  const result = await runAgentTask(task).finally(() => (issue.direct ? undefined : stopped(productRepo, issue)));
  // What it left, ronin publishes (#1220); refused, the work is blocked with why.
  if (!(await publishWork(issue))) return;
  if (!needsMoreInfo(result)) return;

  const slices = await getSlices(targetOf(issue)).catch(() => []);
  const pr = slices.find((s) => s.index === index)?.prNumber ?? null;
  await notifyBlocker({ issueUrl: issue.url, ...stopOf(report, issue, slices.length > 1 ? { index, title } : null, pr) });
  await setState(targetOf(issue), 'blocked');
}

// Without it the part counts as started a while longer, and nothing else.
const stopped = (repo: string, issue: TrackingIssue) =>
  partStopped(getDb(), repo, targetOf(issue)).catch((error: unknown) => log.error(`${issue.title}: no se pudo anotar que su corrida terminó`, error));

// The block of a slice that stopped, from what it reported. The notice
// first, as every block: its record is the block's reason in the model
// (#501).
export function stopOf(
  report: ActionInput<'result.report'> | null,
  issue: Pick<TrackingIssue, 'number'>,
  slice: { index: number; title: string } | null,
  pr: number | null,
): Omit<BlockerNotification, 'issueUrl'> {
  const task = report?.waitingFor === 'task';
  const dashboard = config.dashboard?.url && issue.number !== null ? `${config.dashboard.url}/${activeRepo().productRepo}/issues/${issue.number}` : null;

  return {
    reason: task ? 'Falta que alguien haga algo para seguir con este issue' : 'ronin necesita información para seguir con este issue',
    cause: 'needs_info',
    excerpt: report?.summary ?? 'La corrida se detuvo sin decir qué falta.',
    waitingFor: task ? 'task' : 'answer',
    ...(!task && report?.questions?.length ? { questions: report.questions } : {}),
    ...(slice ? { slice } : {}),
    ...(pr !== null ? { prUrl: prUrl(pr) } : {}),
    ...(dashboard ? { dashboardUrl: dashboard } : {}),
  };
}
