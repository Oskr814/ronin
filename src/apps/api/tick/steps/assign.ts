// An issue handed to ronin (assigned or delegated) and its single slice.
import { listAssignedIssues, addIssueLabel, type TrackingIssue } from '@platform/github/github.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { runAgentTask, type AgentTask } from '@platform/agents/agent-task.js';
import { sliceTask } from '@domains/develop/slices/prompts.js';
import { getDb } from '@platform/db/db.js';
import { LABEL_DIRECT_ISSUE, LABEL_MANAGED, LABEL_STATES } from '@platform/config/config.js';
import { modelWrites } from '@domains/model/writes.js';
import { delegatedIssues } from '@domains/model/ingest.js';
import type { TickWork } from '@domains/model/types.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { targetOf, taskIssueOf, setState, issueUrl, trackingIssueOf } from '../work.js';

// A directly-assigned issue (see discoverAssignedIssues below) and a spec's
// tracking issue share the exact same slice-checklist machinery; this is the
// one place that decides which agent prompt a given slice actually needs.
// LABEL_DIRECT_ISSUE (applied only by discoverAssignedIssues, never by a
// human) is what tells the two apart — see
// docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md (original
// design, since generalized from bug-only intake to any assigned issue).
// Exported for direct unit testing.
export function agentTaskFor(issue: TrackingIssue, sliceIndex: number, sliceTitle: string): AgentTask {
  return issue.labels.includes(LABEL_DIRECT_ISSUE)
    ? sliceTask({ type: 'fix-issue', issue: taskIssueOf(issue), sliceIndex, sliceTitle })
    : sliceTask({ type: 'implement-slice', issue: taskIssueOf(issue), sliceIndex, sliceTitle });
}

// Reads the RONIN_STATUS marker a 'fix-issue' run ends its response with
// (see its prompt in domains/develop/slices/prompts.ts) to tell "abstained, needs a human answer"
// apart from "opened a PR normally" — the only way the supervisor finds out,
// since runAgentTask's result is otherwise opaque. Exported for direct unit
// testing.
export function needsMoreInfo(agentResult: string): boolean {
  return /RONIN_STATUS:\s*needs-info/i.test(agentResult);
}

// Discovery source: a human assigns any open issue to the `ronin` account
// (GitHub's native Assignees field) — same "andá" signal as a spec PR's
// assignment, but without a draft/ready step or a required label, since a
// GitHub issue has no draft state. Unlike specs, no mirror tracking issue is
// created: the issue itself becomes the tracked unit, seeded with a
// single-slice checklist so the rest of the pipeline (merge gate,
// fix-review/fix-e2e cycles) treats it exactly like a spec's tracking issue.
// Whether there's enough context to act on it is judged per-issue by the
// agent itself (see domains/develop/slices/prompts.ts's 'fix-issue' prompt and its
// RONIN_STATUS marker, read back in tickOneRepo below) rather than gated
// here by a label. See
// docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md (original
// design, since generalized from bug-only intake to any assigned issue).
// Returns the issues successfully moved to in-progress this call — see
// tickOneRepo, which merges these into its own listTrackingIssues('in-progress')
// read instead of trusting that read alone. Needed because GitHub's
// issue-list-by-label query can lag a few seconds behind a label this same
// function just applied: without the merge, an issue assigned via webhook
// got labeled ronin:in-progress but its first slice didn't start until the
// *next* tick noticed it — silently defeating the point of reacting to the
// webhook quickly. Discovered live once the cron's reconciliation interval
// was widened (see README.md's Webhooks section) and the gap became visible.
export async function discoverAssignedIssues(): Promise<TrackingIssue[]> {
  const started: TrackingIssue[] = [];
  for (const issue of await listAssignedIssues()) {
    const one = await startIssue(issue);
    if (one) started.push(one);
  }
  return started;
}

// What a person delegated from the dashboard (items/actions.ts, Delegar a
// ronin): a work ready in the model. In every mode since B5c; in personal
// mode (#503) the only way, as ronin's account is the dev's and an issue
// assigned to it is just the dev's.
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
// it couldn't start: it's blocked, with the reason. One of the repo's on
// GitHub gets ronin's labels; one of another tracker shows it as the model
// reflects it (#501, B6a).
async function startIssue(work: Pick<TickWork, 'number' | 'title'> & Partial<Pick<TickWork, 'ref' | 'key' | 'url'>>): Promise<TrackingIssue | null> {
  const issue = trackingIssueOf({ url: null, ...work, origin: 'assigned', options: {}, attempts: 0 });
  try {
    // Added first, before anything else can fail, so a partial failure
    // still leaves the issue ronin-managed (and therefore reachable via
    // listTrackingIssues once set to blocked below) instead of retried
    // forever as "not yet picked up".
    if (work.number !== null) {
      await addIssueLabel(work.number, LABEL_MANAGED);
      await addIssueLabel(work.number, LABEL_DIRECT_ISSUE);
    }
    await modelWrites().seedTask(targetOf(issue), `Fix — ${work.title}`);
    await setState(targetOf(issue), 'in-progress');
    return { ...issue, labels: [LABEL_MANAGED, LABEL_DIRECT_ISSUE, LABEL_STATES['in-progress']] };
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

// Runs the slice's task. fix-issue is the only task type that may
// legitimately abstain (issue lacks enough context — see its prompt in
// domains/develop/slices/prompts.ts) and end without opening a PR. Without the block
// below, the issue would stay labeled ronin:in-progress forever and get
// retried, unattended, every single tick — see the discoverAssignedIssues
// design note.
export async function startSlice(issue: TrackingIssue, index: number, title: string): Promise<void> {
  const task = agentTaskFor(issue, index, title);
  const result = await runAgentTask(task);
  if (task.type !== 'fix-issue' || !needsMoreInfo(result)) return;

  // What it needs is on the issue: its questions, or what it reported when it
  // stopped without asking (agent-task.ts's needsInfoWithoutQuestions). The
  // notice first, as every block: its record is the block's reason in the
  // model (#501).
  await notifyBlocker({
    issueUrl: issue.url,
    reason: 'ronin necesita información para seguir con este issue',
    cause: 'needs_info',
    excerpt: 'Lo que falta está en el issue: respóndelo ahí.',
  });
  await setState(targetOf(issue), 'blocked');
}
