import { AsyncLocalStorage } from 'node:async_hooks';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { getFailedChecks } from '@platform/github/github.js';
import { failureSignature } from '@platform/agents/failure-signature.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { quotaWait } from '@platform/quotas/gate.js';
import { readLocalState } from '@platform/state/local-state.js';
import { doubleWrite } from '@domains/model/double-write.js';
import { shadowOn } from '@domains/model/flag.js';
import { commentOrders } from '@domains/commands/mentions.js';
import { TABLERO_MENTION_KINDS } from '@platform/commands/mentions.js';
import { waitingCommands } from '@platform/commands/store.js';
import { refKey } from '@domains/model/keys.js';
import type { Action, Failure } from '@domains/planner/decide.js';
import { planWork, type Planned, type PlannerDeps } from '@domains/planner/planner.js';
import { recordDiff, sameDecision, describe, type Observed } from '@domains/planner/shadow.js';
import { failureOf } from '@domains/planner/snapshot.js';
import type { StackedPr } from '@domains/slices/index.js';

// The planner in shadow over the tick's issue path (#501, S3 step 3): with
// `"model": { "decide": "shadow" }`, an issue's job runs as always, and
// also (1) once its stack is known, the planner reads the model and decides
// without acting, and (2) each step the tick takes is observed. At the end
// of the job both go to domains/planner/shadow.ts, which writes a
// planner.diff when they differ. Nothing here can change what the tick
// does: every failure is only logged.
//
// What isn't compared: a pass that answered mentions or commands on a PR
// written on GitHub, which the planner doesn't see, and one cut by an
// error, where the tick didn't get to decide everything. Without orders in
// comments (§8 step 4), what was asked from the tablero is compared up to
// there: which PRs answer it. The planner decides the rest after the
// answers (tick.ts's planIssue), and by the end of the pass the tick has
// already acted on it.

interface Pass {
  issue: number;
  planned: Planned | null;
  seen: Observed[];
  skip: string | null;
}

const passes = new AsyncLocalStorage<Pass>();

// Runs an issue's job, in shadow when the repo has it on.
export async function inShadow(issue: number, job: () => Promise<void>): Promise<void> {
  if (!safely(() => shadowOn(activeRepo()), false)) return job();

  const pass: Pass = { issue, planned: null, seen: [], skip: null };
  await passes.run(pass, job);
  await settle(pass).catch((error) => log.error(`sombra ${activeRepo().productRepo}#${issue}: no se pudo comparar`, error));
}

// The tick knows the issue's stack: the planner decides from here. The
// stack's PRs go to the model first (the double write records them at
// each one's turn, too late for a snapshot taken now).
export async function shadowDecide(issue: number, stack: StackedPr[], hasSpec: () => Promise<boolean>): Promise<void> {
  const pass = passes.getStore();
  if (!pass || pass.issue !== issue) return;

  try {
    for (const pr of stack) {
      await doubleWrite().slicePr(issue, pr.sliceIndex, {
        number: pr.number,
        url: `https://github.com/${activeRepo().productRepo}/pull/${pr.number}`,
        branch: pr.headRefName,
        draft: pr.isDraft,
        headSha: pr.headRefOid,
      });
    }
    pass.planned = await planWork(plannerDeps(hasSpec, { requests: !commentOrders() }), issue);
    if (!pass.planned) pass.skip = 'el modelo no tiene el trabajo';
  } catch (error) {
    pass.skip = `el planificador no pudo decidir: ${(error as Error).message}`;
  }
}

// A step the tick took.
export function observe(action: Action): void {
  passes.getStore()?.seen.push(action);
}

// A step on a PR's change, by its number.
export function observeOn(prNumber: number, action: (change: string) => Action): void {
  const pass = passes.getStore();
  if (pass) pass.seen.push(action(refKey(activeRepo().productRepo, prNumber)));
}

// The tick's last agent run was cut by the quota: it waited.
export function observeQuotaCut(): void {
  const pass = passes.getStore();
  const last = pass?.seen.at(-1);
  if (!pass || !last || !['start_task', 'plan', 'internal_review', 'fix_review', 'fix_checks'].includes(last.kind)) return;

  pass.seen[pass.seen.length - 1] = { kind: 'wait', reason: 'quota', ...('change' in last ? { change: last.change } : {}) };
}

// This pass isn't compared.
export function skipShadow(why: string): void {
  const pass = passes.getStore();
  if (pass && !pass.skip) pass.skip = why;
}

async function settle(pass: Pass): Promise<void> {
  const where = `${activeRepo().productRepo}#${pass.issue}`;
  if (pass.skip || !pass.planned) {
    log.info(`sombra ${where}: no se compara (${pass.skip ?? 'sin decisión'})`);
    return;
  }

  const { planned } = pass;
  const answering = planned.actions.length > 0 && planned.actions.every((a) => a.kind === 'answer');
  const seen = answering ? pass.seen.filter((a) => a.kind === 'answer') : pass.seen;
  if (sameDecision(seen, planned.actions)) {
    log.info(`sombra ${where}: coincide (${planned.actions.map(describe).join(', ')})`);
    return;
  }

  log.info(`sombra ${where}: difiere. El tick: ${seen.map(describe).join(', ') || 'nada'}. El planificador: ${planned.actions.map(describe).join(', ')}`);
  const db = getDb();
  if (!db) return;

  await recordDiff(db, { workId: planned.workId, expected: seen, found: planned.actions, snapshot: planned.snapshot });
}

// What the planner reads with, in the active repo. `requests`: whether it
// reads what was asked from the tablero on each PR; not when the tick
// answers it (with orders in comments, or once answered in this pass).
export function plannerDeps(hasSpec: () => Promise<boolean>, opts: { requests?: boolean } = {}): PlannerDeps {
  const db = getDb();
  if (!db) throw new Error('sin base');

  const registry = connectionRegistry();
  const repo = activeRepo().productRepo;

  return {
    ...(opts.requests ? { requests: async (prNumber: number) => (await waitingCommands(db, repo, prNumber, TABLERO_MENTION_KINDS)).length } : {}),
    db,
    repo,
    rootBranch: (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, ''),
    code: (connectionId) => registry.resolve(connectionId, 'code'),
    counters: readLocalState,
    hasSpec: async () => hasSpec(),
    quota: async () => !(await quotaWait()),
    limits: {
      slice: config.sliceAttemptLimit,
      e2eRetries: config.e2eRetryLimit,
      e2eHard: config.e2eAttemptHardLimit,
      checksPending: config.checksPendingRetryLimit,
      retarget: config.retargetRetryLimit,
    },
    failure: failureOfPr,
  };
}

// As blockOnFailingChecks reads it: the checks' logs, their fingerprint,
// and how many times ronin saw it. Without the logs, only the attempts.
async function failureOfPr(prNumber: number): Promise<Failure> {
  const seen = (await readLocalState()).failureSignatures[prNumber];
  try {
    const failed = await getFailedChecks(prNumber);
    if (failed.length > 0 && failed.every((c) => c.outOfMinutes)) return failureOf(failed, null, seen);

    return failureOf(failed, failureSignature(failed).hash, seen);
  } catch {
    return failureOf([], null, seen);
  }
}

function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
