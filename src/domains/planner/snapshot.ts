import type { Db } from '@platform/db/db.js';
import type { ChangeState, WorkOrigin } from '@platform/db/schema.js';
import type { CodeIntegration, ExternalChange } from '@platform/integrations/contract/code.js';
import { refOfTarget, type WorkTarget } from '@domains/model/keys.js';
import type { ChangeView, ChecksState, Failure, TaskView, WorkSnapshot } from './decide.js';

// The snapshot the planner decides with (#501, S3 step 3): the work, its
// tasks and its changes from the model; what only the code integration
// knows of each open change (its base, draft, checks and reviews); and
// ronin's own counters, which live in repo_state for now. Reading writes
// nothing.

export interface SnapshotDeps {
  db: Db;
  // owner/name of the project.
  repo: string;
  rootBranch: string;
  code: (connectionId: string) => Promise<CodeIntegration>;
  counters: () => Promise<Counters>;
  // The work's issue links spec files its plan can read again.
  hasSpec: (work: WorkTarget) => Promise<boolean>;
  // The agent can run now.
  quota: () => Promise<boolean>;
  // How many of the tablero's requests on the PR wait for an answer (#446).
  // Absent: none is read, as when the tick already answered them.
  requests?: (prNumber: number) => Promise<number>;
}

// ronin's own counters per PR number (platform/state/local-state.ts).
export interface Counters {
  checksPendingCounts: Record<string, number>;
  failureSignatures: Record<string, Record<string, number>>;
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

// The work of the project's issue; null if the model doesn't have it.
export async function readSnapshot(deps: SnapshotDeps, target: WorkTarget): Promise<ReadWork | null> {
  const { connectionId, externalId } = refOfTarget(deps.repo, target);
  let query = deps.db
    .selectFrom('external_refs')
    .innerJoin('works', 'works.id', 'external_refs.entity_id')
    .select(['works.id', 'works.origin', 'works.options'])
    .where('external_refs.entity_type', '=', 'work')
    .where('external_refs.kind', '=', 'work')
    .where('external_refs.external_id', '=', externalId);
  if (connectionId) query = query.where('external_refs.connection_id', '=', connectionId);
  const work = await query.executeTakeFirst();
  if (!work) return null;

  const tasks = await deps.db
    .selectFrom('tasks')
    .leftJoin('changes', 'changes.id', 'tasks.change_id')
    .select(['tasks.position', 'tasks.state', 'tasks.change_id', 'changes.state as changeState'])
    .where('tasks.work_id', '=', work.id)
    .orderBy('tasks.position')
    .execute();

  const open = await deps.db
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.id', 'changes.attempts', 'external_refs.external_id', 'external_refs.connection_id', 'external_refs.url'])
    .where('changes.work_id', '=', work.id)
    .where('changes.state', '=', 'open')
    .execute();

  const counters = await deps.counters();
  const now = new Map<string, ChangeState>();
  const changes: ChangeView[] = [];
  const numbers = new Map<string, number>();
  const read = await readChanges(deps, open);
  for (const row of open) {
    const external = read.get(row.id)!;
    // Merged or closed since the model last heard: it's no longer in the stack.
    now.set(row.id, external.state);
    if (external.state !== 'open') continue;

    const number = numberOf(row.external_id);
    const position = tasks.find((t) => t.change_id === row.id)?.position ?? positionOfBranch(external.branch);
    if (number === null || position === null) continue;

    numbers.set(row.external_id, number);
    const requests = deps.requests ? await deps.requests(number) : 0;
    // Asked only of a change without checks: one with them is in a repo that runs CI.
    const ci = ciChecks(external).length > 0 || (await runsCi(await deps.code(row.connection_id), external));
    changes.push({ ...viewOf(external, row.external_id, position, row.attempts, number, counters, ci), requests });
  }
  changes.sort((a, b) => a.position - b.position);

  // A change merged since the model last heard merges its task too.
  const taskViews: TaskView[] = tasks.map((t) => {
    const changeState = t.change_id ? (now.get(t.change_id) ?? t.changeState ?? null) : null;

    return { position: t.position, state: changeState === 'merged' ? 'merged' : t.state, changeState };
  });
  const hasSpec = taskViews.length === 0 && changes.length === 0 ? await deps.hasSpec(target) : false;

  return {
    workId: work.id,
    numbers,
    snapshot: {
      origin: work.origin as WorkOrigin,
      stackPrs: (work.options as Record<string, unknown>).stackPrs === true,
      hasSpec,
      tasks: taskViews,
      changes,
      rootBranch: deps.rootBranch,
      quota: await deps.quota(),
    },
  };
}

// The work's open changes, one read per connection and not one per change
// (#548): a stack of slices is as cheap as a single PR.
async function readChanges(
  deps: SnapshotDeps,
  rows: { id: string; external_id: string; connection_id: string; url: string | null }[],
): Promise<Map<string, ExternalChange>> {
  const byConnection = new Map<string, typeof rows>();
  for (const row of rows) byConnection.set(row.connection_id, [...(byConnection.get(row.connection_id) ?? []), row]);

  const read = new Map<string, ExternalChange>();
  for (const [connectionId, group] of byConnection) {
    const code = await deps.code(connectionId);
    const changes = await code.getChanges(group.map((row) => ({ connectionId, kind: 'change', id: row.external_id, ...(row.url ? { url: row.url } : {}) })));
    group.forEach((row, i) => read.set(row.id, changes[i]!));
  }

  return read;
}

// Why a change's checks fail, from its failed checks: the fingerprint and
// how many times ronin saw it before (failure-signature.ts).
export function failureOf(failed: { outOfMinutes?: boolean }[], signature: string | null, seen: Record<string, number> | undefined): Failure {
  return {
    outOfMinutes: failed.length > 0 && failed.every((c) => c.outOfMinutes),
    signature,
    seen: signature ? (seen?.[signature] ?? 0) : 0,
  };
}

function viewOf(
  external: ExternalChange,
  key: string,
  position: number,
  attempts: number,
  number: number,
  counters: Counters,
  ci: boolean,
): Omit<ChangeView, 'requests'> {
  return {
    key,
    position,
    base: external.base,
    draft: external.draft,
    checks: checksOf(external, ci),
    reviewDecision: external.reviewDecision,
    changesOnHead: external.reviews.some((r) => r.state === 'changes_requested' && r.commitSha === external.headSha),
    attempts,
    checksPendingCount: counters.checksPendingCounts[number] ?? 0,
    internalReviewDue: internalReviewDue(counters, number, external.headSha),
  };
}

// What the CI says about the code. ronin's own statuses (ronin/review,
// ronin/fix-comments…) report its work on the change, not the code. With
// none at all yet, CI hasn't started: pending. In a project that runs no
// CI (`runsCi` false) none will come: passing, and nothing waits for it.
async function runsCi(code: CodeIntegration, change: ExternalChange): Promise<boolean> {
  return code.runsCi ? code.runsCi(change.project) : true;
}

const ciChecks = (change: Pick<ExternalChange, 'checks'>) => change.checks.filter((c) => !c.name.startsWith('ronin/'));

export function checksOf(change: Pick<ExternalChange, 'checks'>, runsCi = true): ChecksState {
  const ci = ciChecks(change);
  if (ci.length === 0) return runsCi ? 'pending' : 'passing';
  if (ci.some((c) => c.state === 'pending')) return 'pending';

  return ci.every((c) => c.state === 'success' || c.state === 'skipped') ? 'passing' : 'failing';
}

// The internal review (#194) is due on a head it neither finished nor
// failed. Before the first seeding every open PR counts as reviewed
// (domains/review/internal.ts), so nothing is due.
function internalReviewDue(counters: Counters, number: number, head: string): boolean {
  if (!counters.internalReviewSeeded) return false;

  return counters.internalReviewedSha[number] !== head && counters.internalReviewFailed[number] !== head;
}

function numberOf(key: string): number | null {
  const match = key.match(/#(\d+)$/);

  return match ? Number(match[1]) : null;
}

// A change the model hasn't linked to its task yet: its slice's branch,
// ronin/<issue>/slice-N.
function positionOfBranch(branch: string): number | null {
  const match = branch.match(/\/slice-(\d+)$/);

  return match ? Number(match[1]) : null;
}
