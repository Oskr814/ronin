import type { RunSummary } from '@platform/agents/run-record.js';
import type { BlockCause } from '@platform/notify/notifier.js';
import type { ReviewDecision, CodeIntegration } from '@platform/integrations/contract/code.js';
import type { TaskState, ChangeState, WorkOrigin } from '@platform/db/schema.js';
import type { Db } from '@platform/db/db.js';
import type { WorkTarget } from '@domains/model/types.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface Limits {
  // Passes with the checks still running.
  checksPending: number;
  // Passes waiting for the bottom change's base to be the root branch.
  retarget: number;
}

export type ChecksState = 'passing' | 'pending' | 'failing';

export interface ChangeView {
  // Its key in the code integration: owner/repo#N.
  key: string;
  // The position of its task.
  position: number;
  base: string;
  draft: boolean;
  checks: ChecksState;
  reviewDecision: ReviewDecision | null;
  attempts: number;
  checksPendingCount: number;
  internalReviewDue: boolean;
  // What was asked from the tablero on it and waits for an answer.
  requests: number;
}

export interface TaskView {
  position: number;
  state: TaskState;
  // The state of its change; null without one.
  changeState: ChangeState | null;
  // What its run left for ronin to publish (#1220): 'review' while its
  // internal review hasn't run on it, which needs quota.
  staged?: 'review' | 'publish';
}

// `due`: to run, for the first time, after the quota cut it or because a
// person took the work up again. `ended`: it ended, or was cut, without
// leaving slices, or there's no spec to plan from.
export type PlanProgress = 'due' | 'running' | 'ended';

export interface WorkSnapshot {
  origin: WorkOrigin;
  // The next task starts while the stack is still open.
  stackPrs: boolean;
  // Where its plan is while it has yet to leave the slices; null once it
  // did, and for a work that waits for none.
  plan: PlanProgress | null;
  tasks: TaskView[];
  // The open ones, from the bottom of the stack up.
  changes: ChangeView[];
  rootBranch: string;
  // The agent can run now.
  quota: boolean;
  // A person paused it (#973): nothing of it starts until they resume it.
  paused: boolean;
}

export type WaitReason =
  'draft' | 'base' | 'approved' | 'changes_requested' | 'quota' | 'turn' | 'checks_running' | 'checks_failing' | 'review' | 'paused' | 'plan';

// Why it blocks: the causes Métricas groups the blocks by, but the tick's own
// and the ones only old blocks have, from when ronin fixed failing checks on its own.
export type BlockReason = Exclude<BlockCause, 'needs_info' | 'exception' | 'checks_failing' | 'same_failure' | 'not_converging'>;

// What a wait counts: an attempt of the change, or one
// more pass with its checks running.
export type Count = 'attempts' | 'checks_pending';

export type Action =
  | { kind: 'start_task'; position: number }
  // What its tasks' runs left, published by ronin (#1220).
  | { kind: 'publish' }
  | { kind: 'plan' }
  | { kind: 'finish' }
  // What it counts before blocking, as the tick does: the attempt that
  // went over the limit.
  | { kind: 'block'; reason: BlockReason; change?: string; count?: Count }
  | { kind: 'wait'; reason: WaitReason; change?: string; count?: Count }
  | { kind: 'internal_review'; change: string }
  // Answer what was asked from the tablero on it.
  | { kind: 'answer'; change: string };

export interface Effects {
  startTask(position: number): Promise<void>;
  publish(): Promise<void>;
  plan(): Promise<void>;
  finish(): Promise<void>;
  block(reason: BlockReason, change: string | null): Promise<void>;
  internalReview(change: string): Promise<void>;
  // What was asked from the tablero on the change.
  answer(change: string): Promise<void>;
  count(change: string, what: Count): Promise<void>;
  resetChecksPending(change: string): Promise<void>;
  // It waits for the agent's quota: its block in the model (quota-blocks.ts).
  waitQuota(change: string | null): Promise<void>;
}

export interface PlannerDeps extends SnapshotDeps {
  limits: Limits;
}

export interface SnapshotDeps {
  db: Db;
  // owner/name of the project.
  repo: string;
  rootBranch: string;
  code: (connectionId: string) => Promise<CodeIntegration>;
  counters: () => Promise<Counters>;
  // The work's issue links spec files its plan can read again.
  hasSpec: (work: WorkTarget) => Promise<boolean>;
  // The last run of the work's plan, as it is now.
  planRun: (work: { id: string; issueNumber: number | null }) => Promise<Pick<RunSummary, 'state' | 'startedAt'> | null>;
  // The agent can run now.
  quota: () => Promise<boolean>;
  // How many of the tablero's requests on the PR wait for an answer (#446).
  // Absent: none is read, as when the tick already answered them.
  requests?: (prNumber: number) => Promise<number>;
}

// ronin's own counters per PR number (platform/state/local-state.ts).
export interface Counters {
  checksPendingCounts: Record<string, number>;
  internalReviewedSha: Record<string, string>;
  internalReviewFailed: Record<string, string>;
  internalReviewSeeded?: boolean;
}

export interface ReadWork {
  workId: string;
  snapshot: WorkSnapshot;
  // The PR number of each open change, by its key.
  numbers: Map<string, number>;
}
