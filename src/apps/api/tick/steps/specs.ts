// A merged spec: its tracking issue, its links and its plan.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { githubClientOf, labelsOf, openPullsWithLabels } from '@platform/integrations/github/legacy-labels.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import type { TrackingIssue } from '@domains/model/types.js';
import { commentOnPr, markPrReady, mergeSpecPr } from '@domains/model/repo-code.js';
import { readRepoIssue, setRepoIssueBody } from '@domains/model/repo-issues.js';
import { handMergedToStart, readSpecPrs, specPathsOfPr, specPrsToStart, type SpecPr } from '@domains/spec/start.js';
import { fetchOriginMain, readSpecFile, extractTitle } from '@domains/spec/spec-content.js';
import { githubTaskIssue, sliceTask, type SpecText } from '@domains/develop/slices/prompts.js';
import type { TaskIssue } from '@domains/develop/slices/types.js';
import { planBranch, issueFromSpecBranch, branchIdOf, specIdFromBranch } from '@domains/model/stack.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { issueResource, tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { getDb } from '@platform/db/db.js';
import { isQuotaWait, logQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import { getOwnApprovals, labelsImported, markLabelsImported } from '@platform/state/local-state.js';
import { removeBranchCheckout } from '@platform/agents/branch-checkout.js';
import { sessionsWithPr } from '@domains/spec/store.js';
import { modelWrites } from '@domains/model/writes.js';
import { importSpecStates, setSpecPrState, specPrStates, specTaken, type SpecPrState } from '@domains/model/pr-flags.js';
import { adoptRepoIssue, repoTracker, createTrackerWork } from '@domains/model/tracker-work.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { prUrl, setState, claim, issueUrl, rootBranchName } from '../work.js';
import { githubWeb } from '@platform/integrations/github/web.js';

// Exported for direct unit testing — otherwise only reachable through
// discoverAssignedSpecs, which needs a lot of unrelated mocking to exercise.
export async function renderTrackingIssueBody(specPaths: string[]): Promise<string> {
  const template = await readFile(join(process.cwd(), 'templates/tracking-issue.md'), 'utf8');
  // rootBranchName(), not a hardcoded "main": the spec file these links
  // point at was just merged onto the active repo's own base branch, which
  // isn't "main" for every repo (see worktreeBaseRef in repo-context.ts) —
  // a hardcoded "main" here produced a 404 for any repo where it differs.
  return template.replaceAll('{{spec_links}}', specLinks(specPaths));
}

function specLinks(specPaths: string[]): string {
  const repoUrl = githubWeb(activeRepo().productRepo);
  return specPaths.map((p) => `- [${p}](${repoUrl}/blob/${rootBranchName()}/${p})`).join('\n');
}

// Prefers a file under a `specs/` subdirectory as the "primary" doc (title,
// issue naming) when a spec PR includes several .md files (e.g. contoso's
// own convention pairs a specs/<name>-design.md with plans/<name>.md) —
// falls back to the first file if nothing matches that shape.
// A spec's folder (#772): its spec.md, the what; otherwise the one under specs/.
export function primarySpecPath(specPaths: string[]): string {
  return specPaths.find((p) => p.includes('/specs/') && p.endsWith('/spec.md')) ?? specPaths.find((p) => p.includes('/specs/')) ?? specPaths[0];
}

// The issue a /spec came from becomes the spec's own tracking issue once the
// spec is merged: its description stays as the person wrote it, with the
// spec's links added at the end (its tasks show after them, as the checklist), and
// it closes when the last slice merges — for a portal request, that's when
// its person hears it was solved. Exported for direct unit testing.
export async function adoptSpecOrigin(origin: number, specPaths: string[]): Promise<{ number: number; url: string }> {
  const body = (await readRepoIssue(origin)).body.trimEnd();
  await setRepoIssueBody(origin, `${body ? `${body}\n\n` : ''}## Spec\n\n${specLinks(specPaths)}\n`);
  return { number: origin, url: issueUrl(origin) };
}

// The issue a merged spec's work goes on (#501, B7c). A /spec's is the
// issue it came from: on GitHub, its number is in the branch
// (ronin/<issue>/spec); on another tracker (ronin/eng-12/spec), its PR is the
// work's change in the model, and the spec's links go on its issue there.
// A spec a person wrote gets a new work in the workspace's tracker. Either
// way the work is in the model from here on (#838): nothing waits for an
// import to bring it. Exported for direct unit testing.
export async function trackSpec(pr: { number: number; headRefName: string }, specPaths: string[], title: string): Promise<{ task: TaskIssue; url: string }> {
  const repo = activeRepo().productRepo;
  const origin = issueFromSpecBranch(pr.headRefName);
  if (origin !== null) {
    const adopted = await adoptSpecOrigin(origin, specPaths);
    await adoptRepoIssue(getDb(), repo, origin, { origin: 'spec', by: null });
    return { task: githubTaskIssue(adopted.number), url: adopted.url };
  }

  const work = await modelWrites().workOfChange(pr.number);
  if (work) {
    await modelWrites().addSpecLinks(work.ref, specLinks(specPaths));
    return { task: { number: null, target: work.ref, branch: branchIdOf(work.key), key: work.key, workId: work.workId }, url: work.url ?? work.key };
  }

  const tracker = await repoTracker(repo);
  if (!tracker) throw new Error(`${repo} no tiene una integración de issues: se elige en Ajustes → Workspaces`);
  const created = await createTrackerWork(
    tracker.db,
    repo,
    { title: `[spec] ${title}`, body: await renderTrackingIssueBody(specPaths) },
    `spec:pr-${pr.number}`,
    { origin: 'spec', by: null },
  );
  const url = created.work.url ?? created.work.key;
  if (tracker.integration === 'github') return { task: githubTaskIssue(Number(created.work.ref.id.split('#').pop())), url };

  return { task: { number: null, target: created.work.ref, branch: branchIdOf(created.work.key), key: created.work.key, workId: created.id }, url };
}

// Discovery source: a spec's PR handed to ronin, in the model (#970,
// domains/model/pr-flags.ts): the one ronin opens for a /spec is, when it
// opens it (domains/spec/pr.ts). Its go signal is GitHub's: a person
// approves it (or, one a person wrote, marks it ready for review). See
// docs/DESIGN.md §1.
// Returns the tracking issues successfully planned this call — same reason
// as discoverDelegatedIssues's own return value: the plan task already ran
// and seeded the slice checklist by the time this returns, but this same
// tick's read of the works in progress can still miss the just-created
// issue, delaying its first slice start by a whole tick for no reason. See
// discoverDelegatedIssues's doc comment.
// A spec ronin wrote and a person merged by hand, without approving it
// first (#772), starts the same way, already merged: `handMerged` are the
// pull requests of the open spec conversations, to look at.
export async function discoverAssignedSpecs(handMerged: number[] = []): Promise<TrackingIssue[]> {
  const started: TrackingIssue[] = [];
  const db = getDb();
  const repo = activeRepo().productRepo;
  await importSpecLabels(handMerged);
  const states = await specPrStates(db, repo);
  const handed = [...states].filter(([, state]) => state === 'ready').map(([n]) => n);
  const looked = [...new Set([...handed, ...handMerged.filter((n) => !specTaken(states.get(n)))])];
  const read = looked.length ? await readSpecPrs(looked) : [];
  const approved = specPrsToStart(read, await getOwnApprovals());
  const merged = read.map(handMergedToStart).filter((pr): pr is SpecPr => pr !== null);
  // Closed, or merged by hand without being one ronin wrote: it never starts, and isn't read again.
  const gone = read.filter((p) => p.state !== 'OPEN' && !merged.some((m) => m.number === p.number) && states.get(p.number) === 'ready');
  for (const pr of gone) await setSpecPrState(db, repo, pr.number, null);
  // Without quota the spec isn't even merged: it waits as it is, ready,
  // and starts once the plan can run (#508). One merged by hand already
  // is: its issue takes the spec, and the planner plans it when the quota is back.
  const prs = [...(approved.length && (await quotaWait()) ? [] : approved), ...merged];

  for (const pr of prs) {
    const byHand = merged.includes(pr);
    try {
      // Claimed on the spec PR itself before doing anything else, so a
      // failure partway through doesn't leave it silently re-picked-up
      // (or silently ignored) on a later tick.
      await markSpecPr(pr.number, 'in-progress');
      const specPaths = await specPathsOfPr(pr.number);
      const primaryPath = primarySpecPath(specPaths);

      // Deliberately skips the approval gate mergeApprovedPr enforces for
      // implementation PRs — this is documentation, and the human already
      // signaled readiness: approving a spec ronin wrote, marking ready one
      // they wrote, merging it. See docs/DESIGN.md §1.
      if (!byHand) {
        if (pr.isDraft) await markPrReady(pr.number);
        await mergeSpecPr(pr.number);
      } else log.info(`spec #${pr.number}: se mergeó a mano, arranca su trabajo`);
      await fetchOriginMain();
      const title = extractTitle(await readSpecFile(primaryPath), primaryPath);

      // A /spec's: the issue it came from (its branch is ronin/<issue>/spec)
      // is the one the work goes on. A spec a person wrote gets a new one.
      const issue = await trackSpec(pr, specPaths, title);
      // Before anything can start: a fix tried before the spec left its
      // task, and the planner would take it for the whole work.
      await modelWrites().awaitPlan(issue.task.target);
      // Without this, the work stays ready forever and the tick's read of
      // the works in progress would never find it.
      await setState(issue.task.target, 'in-progress');
      await claim(issue.task.target);
      await markSpecPr(pr.number, 'done');
      // The spec PR itself is merged and mostly done at this point — this
      // is the one place a human watching that PR (not the tracking issue)
      // finds out where the actual work moved to.
      await commentOnPr(pr.number, `🚀 Started: tracked in ${issue.url}`, 'spec-started');
      // A delegated issue that waited for an answer and became a spec
      // instead: the spec answers it. Before the plan, so the planner sees
      // one that's cut, and blocks it for that.
      await modelWrites().unblock(issue.task.target, null);
      // The plan leaves the work's tasks, which the issue shows as its checklist.
      await runPlan(issue.task, specPaths);
      if (issue.task.number !== null) started.push({ number: issue.task.number, title: `[spec] ${title}`, url: issue.url, direct: false, attempts: 0 });
    } catch (error) {
      // A monthly spend/usage cap is transient and resolves on its own —
      // never a reason to block on a human. Leave state as-is and retry on
      // a later tick. See AgentQuotaError.
      // Cut halfway, the spec is already merged and its issue has no slices:
      // the planner plans it again once the quota is back (#508).
      if (isQuotaWait(error)) {
        logQuotaWait(`spec PR #${pr.number}`, error);
        continue;
      }
      await notifyBlocker({
        issueUrl: prUrl(pr.number),
        reason: `Excepción no manejada procesando el pull request del spec: ${(error as Error).message}`,
        cause: 'exception',
      });
      await markSpecPr(pr.number, 'blocked').catch(() => {});
    }
  }
  return started;
}

// A spec PR's state, in the model only: ronin doesn't show it with labels (#970).
async function markSpecPr(prNumber: number, state: SpecPrState): Promise<void> {
  await setSpecPrState(getDb(), activeRepo().productRepo, prNumber, state);
}

// The spec PRs handed to ronin and their state labels, from before the
// model kept them (#970): read once per repo, the first tick after the
// update, and never again. Never over what the model already has.
async function importSpecLabels(handMerged: number[]): Promise<void> {
  if (await labelsImported('spec')) return;
  const states = await legacySpecPrStates(activeRepo().productRepo, handMerged);
  await importSpecStates(getDb(), activeRepo().productRepo, states);
  await markLabelsImported('spec');
  log.info(`specs: ${states.size} pull request(s) de spec pasaron al modelo`);
}

// The labels a spec PR's state had on GitHub before the model kept it
// (#970): only the import reads them, and ronin doesn't write them.
const LEGACY_STATE_LABELS: Record<SpecPrState, string> = {
  ready: 'ronin:ready',
  'in-progress': 'ronin:in-progress',
  blocked: 'ronin:blocked',
  done: 'ronin:done',
};

// The state a spec PR's labels say, before the model kept it (#970).
export function specStateOfLabels(labels: string[]): SpecPrState | null {
  return (Object.keys(LEGACY_STATE_LABELS) as SpecPrState[]).find((state) => labels.includes(LEGACY_STATE_LABELS[state])) ?? null;
}

// The spec PRs as GitHub had them before the model (#970), read once per
// repo with its GitHub connection to bring them into it: the open ones
// assigned to the connection's account (as a GitHub App, which can't be
// assigned, the ones it wrote, by their author), handed to it (`ready`)
// unless a state label says how they went; and of `others` (the pull
// requests of the spec conversations still open), the ones with a state
// label. Another integration never had the labels: nothing.
export async function legacySpecPrStates(repo: string, others: number[]): Promise<Map<number, SpecPrState>> {
  const states = new Map<number, SpecPrState>();
  const code = await codeOf(repo);
  const client = githubClientOf(code.code);
  if (!client) return states;

  const { profile, identity } = code.code.actor;
  const login = identity?.login ?? null;
  const pulls = await openPullsWithLabels(client, repo);
  const handed =
    profile === 'app'
      ? pulls.filter((p) => sameLogin(p.author, login) && specIdFromBranch(p.headRefName) !== null)
      : pulls.filter((p) => p.assignees.some((a) => sameLogin(a, login)));
  for (const pr of handed) states.set(pr.number, specStateOfLabels(pr.labels) ?? 'ready');

  for (const n of others.filter((o) => !states.has(o))) {
    const state = specStateOfLabels(await labelsOf(client, repo, n));
    if (state) states.set(n, state);
  }

  return states;
}

// The pull requests of the spec conversations still open: one merged by
// hand starts its work before sweepSpecs closes its conversation.
export async function specPrNumbers(): Promise<number[]> {
  const db = getDb();

  return (await sessionsWithPr(db, activeRepo().productRepo)).map((s) => s.prNumber!);
}

// The plan of a spec: leaves the work's tasks (its tasks.set action).
// Its worktree never has a PR (see stack.ts's planBranch), so unlike every
// other task type it never goes through the merge-time cleanup in
// planIssue — cleaned up here, right after, whatever the outcome.
// Held while the plan runs: its worktree has no PR, and the tick's
// sweepOrphanedWorktrees would otherwise take it from under it when an
// event handler is the one running this.
export async function runPlan(issue: TaskIssue, specPaths: string[], specFiles?: SpecText[]): Promise<void> {
  const locked = await tryLockResource(issueResource(issue.branch));
  try {
    await runAgentTask(sliceTask({ type: 'plan', issue, specPaths, ...(specFiles?.length ? { specFiles } : {}) }));
  } finally {
    await removeBranchCheckout(planBranch(issue.branch));
    if (locked) await unlockResource(issueResource(issue.branch));
  }
}

// The spec files a spec's issue links to (renderTrackingIssueBody,
// adoptSpecOrigin): what its plan reads when it runs again. Exported for
// direct unit testing.
export function specPathsOf(body: string): string[] {
  const blob = githubWeb(`${activeRepo().productRepo}/blob/`);
  // [text](url), or [text](<url>) as Linear saves it.
  const paths = [...body.matchAll(/\]\(<?(https?:\/\/[^)\s>]+)>?\)/g)]
    .map(([, url]) => url!)
    .filter((url) => url.toLowerCase().startsWith(blob.toLowerCase()))
    .map((url) => url.slice(blob.length).split('/').slice(1).join('/'))
    .filter(Boolean);
  return [...new Set(paths)];
}
