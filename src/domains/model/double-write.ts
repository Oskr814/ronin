import type { AgentQuotaError } from '@platform/agents/errors.js';
import { repoAccount, repoAgentResource } from '@platform/agents/repo-agent.js';
import { activeRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { SpecStatus } from '@platform/config/config.js';
import { getBlocks } from '@platform/state/local-state.js';
import { openBlock, resolveBlock } from '@domains/work/blocks.js';
import { recordEvent, type EventContext, type Querier } from '@domains/work/events.js';
import { InvalidMoveError } from '@domains/work/states.js';
import { moveChange, moveTask, moveWork, settleProgress } from '@domains/work/work.js';
import { reflectOn, writeOn } from './flag.js';
import { BLOCK_LABELED, refKey } from './keys.js';
import { blockOnQuota } from './quota-blocks.js';
import { reflectWork } from './reflect.js';

// The double write (#501, docs/INTEGRATIONS.md §8 step 2): with
// `"model": { "write": true }`, each decision the tick writes to GitHub
// (a state label, a slice's PR, a merge, an attempt, a block) is also
// written to the model by the core, at that moment. The labels and the
// checklist still go out as before and still decide; the hourly import
// keeps comparing, and its differences say whether the two agree.
//
// What it writes:
// - The work's state, from the state label: in-progress is in review when
//   every task still to merge has its change open and out of draft.
//   Blocked isn't a state: the block is.
// - Its tasks, from the checklist the plan or the seed wrote.
// - A slice's open PR: its change (created if the model doesn't have it,
//   with its draft and head, which the code integration says, §6) and the
//   task in review; merged, both merged.
// - The attempts (the issue's and each PR's), the runner that holds it, and
//   the block of ronin:blocked (reason `labeled`, as the import writes it)
//   and its unblocking.
// - The block of a work whose agent had no quota (`quota_exhausted`,
//   quota-blocks.ts): only in the model, since the tick waits without
//   blocking on GitHub.
//
// With `"model": { "reflect": true }` (§8 step 3), each write also queues
// the work's reflection in the outbox, in its transaction (reflect.ts):
// the state labels and ronin:blocked go out from the model, and the tick
// stops writing them. A write says whether it was written, so the tick
// writes the labels itself when it wasn't.
//
// It never fails the tick: an error is logged and the import catches up.
// A move the state machine doesn't allow is written as a model.mismatch
// event instead of a move. A work the model doesn't have yet (an issue the
// tick just took) brings an import of its repo first, once per process.

export interface DoubleWriteDeps {
  db: Db;
  repo: string;
  // What writes it: the tick, the dashboard.
  source: string;
  // Runs the import of the repo, for a work the model doesn't have yet.
  importRepo?: (repo: string) => Promise<void>;
  // The state labels are the model's reflection (§8 step 3).
  reflect?: boolean;
}

export interface SlicePr {
  number: number;
  url: string;
  branch: string;
  draft: boolean;
  headSha?: string | null;
}

export interface ChecklistSlice {
  index: number;
  title: string;
  checked: boolean;
  prNumber: number | null;
}

interface WorkRef {
  id: string;
  projectId: string | null;
  connectionId: string;
}

const imported = new Set<string>();

export class DoubleWrite {
  constructor(private readonly deps: DoubleWriteDeps) {}

  // Whether the labels go out from the model: then the tick doesn't write them.
  get reflects(): boolean {
    return this.deps.reflect === true;
  }

  private get ctx(): EventContext {
    return { source: this.deps.source };
  }

  // The state label the tick just put on the issue (with reflect, the one
  // it would put).
  async state(issue: number, label: SpecStatus): Promise<boolean> {
    return this.on(issue, `estado ${label}`, async (trx, work) => {
      if (label === 'blocked') return;
      if (label === 'ready') return this.move(trx, work, 'ready', label);
      if (label === 'done') return this.move(trx, work, 'done', label);

      const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
      if (state === 'in_progress' || state === 'in_review') await settleProgress(trx, this.ctx, work.id);
      else await this.move(trx, work, 'in_progress', label).then(() => settleProgress(trx, this.ctx, work.id));
    });
  }

  // The checklist the plan or the seed wrote, read only when the repo has
  // the double write on: one task per slice, by position. A task already
  // there keeps its state; its title follows.
  async tasks(issue: number, read: () => Promise<ChecklistSlice[]>): Promise<void> {
    await this.on(issue, 'tareas', async (trx, work) => {
      const slices = await read();
      const have = await trx.selectFrom('tasks').select(['id', 'position', 'title']).where('work_id', '=', work.id).execute();

      for (const slice of slices) {
        const position = slice.index + 1;
        const current = have.find((t) => t.position === position);
        if (current) {
          if (current.title === slice.title) continue;

          await trx.updateTable('tasks').set({ title: slice.title, updated_at: new Date().toISOString() }).where('id', '=', current.id).execute();
          await recordEvent(trx, this.ctx, { entity: { type: 'task', id: current.id }, kind: 'task.updated', payload: { work: work.id, position } });
          continue;
        }

        const change = slice.prNumber !== null ? await this.changeId(trx, slice.prNumber) : null;
        const state = slice.checked ? 'merged' : change ? 'in_review' : 'pending';
        const { id } = await trx
          .insertInto('tasks')
          .values({ work_id: work.id, position, title: slice.title, state, change_id: change })
          .returning('id')
          .executeTakeFirstOrThrow();
        await recordEvent(trx, this.ctx, { entity: { type: 'task', id }, kind: 'task.created', payload: { work: work.id, position, state } });
      }
    });
  }

  // A slice's open PR, as the tick reads it on every pass: its change
  // (created if the model doesn't have it, else its draft and head brought
  // up to date) and the task, in review.
  async slicePr(issue: number, index: number, pr: SlicePr): Promise<void> {
    await this.on(issue, `PR de la slice ${index + 1}`, async (trx, work) => {
      const existing = await this.changeId(trx, pr.number);
      const changeId = existing ?? (await this.createChange(trx, work, pr));
      if (existing) await this.refreshChange(trx, existing, pr);

      const task = await this.task(trx, work, index);
      if (!task) return;

      if (task.change_id !== changeId) {
        await trx.updateTable('tasks').set({ change_id: changeId, updated_at: new Date().toISOString() }).where('id', '=', task.id).execute();
      }
      await this.guard(trx, work, () => moveTask(trx, this.ctx, task.id, 'in_review', { payload: { pr: pr.number } }), 'in_review');
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // A slice's PR merged: the change and the task.
  async sliceMerged(issue: number, index: number, prNumber: number): Promise<void> {
    await this.on(issue, `slice ${index + 1} mergeada`, async (trx, work) => {
      const changeId = await this.changeId(trx, prNumber);
      if (changeId) await this.guard(trx, work, () => moveChange(trx, this.ctx, changeId, 'merged'), 'merged');

      const task = await this.task(trx, work, index);
      if (task) await this.guard(trx, work, () => moveTask(trx, this.ctx, task.id, 'merged', { payload: { pr: prNumber } }), 'merged');
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  async attempts(issue: number, count: number): Promise<void> {
    await this.on(issue, 'intentos', async (trx, work) => {
      const updated = await trx
        .updateTable('works')
        .set({ attempts: count, updated_at: new Date().toISOString() })
        .where('id', '=', work.id)
        .where('attempts', '!=', count)
        .executeTakeFirst();
      if (updated.numUpdatedRows > 0n)
        await recordEvent(trx, this.ctx, { entity: { type: 'work', id: work.id }, kind: 'work.attempts', payload: { attempts: count } });
    });
  }

  // The attempts of a slice's PR (its ronin:attempts-N): fix-review,
  // fix-e2e and the wait for its base count there.
  async changeAttempts(issue: number, prNumber: number, count: number): Promise<void> {
    await this.on(issue, `intentos del PR #${prNumber}`, async (trx) => {
      const changeId = await this.changeId(trx, prNumber);
      if (!changeId) return;

      const updated = await trx
        .updateTable('changes')
        .set({ attempts: count, updated_at: new Date().toISOString() })
        .where('id', '=', changeId)
        .where('attempts', '!=', count)
        .executeTakeFirst();
      if (updated.numUpdatedRows > 0n)
        await recordEvent(trx, this.ctx, { entity: { type: 'change', id: changeId }, kind: 'change.attempts', payload: { attempts: count } });
    });
  }

  // The runner that holds the issue (ronin:runner-<id>), or none.
  async runner(issue: number, runnerId: string | null): Promise<void> {
    await this.on(issue, 'runner', async (trx, work) => {
      const updated = await trx
        .updateTable('works')
        .set({ runner_id: runnerId, updated_at: new Date().toISOString() })
        .where('id', '=', work.id)
        .where((eb) => (runnerId === null ? eb('runner_id', 'is not', null) : eb.or([eb('runner_id', 'is', null), eb('runner_id', '!=', runnerId)])))
        .executeTakeFirst();
      if (updated.numUpdatedRows > 0n)
        await recordEvent(trx, this.ctx, { entity: { type: 'work', id: work.id }, kind: 'work.runner', payload: { runner: runnerId } });
    });
  }

  // ronin:blocked, with the record notifyBlocker kept (repo_state): the
  // block the import would write for it, with no reason when there's no
  // record (as the import writes it then).
  async blocked(issue: number): Promise<boolean> {
    return this.on(issue, 'bloqueo', async (trx, work) => {
      const record = (await getBlocks())[issue];

      await openBlock(trx, this.ctx, {
        on: { type: 'work', id: work.id },
        reason: BLOCK_LABELED,
        detail: record?.reason ?? null,
        unblock: record ? { source: 'repo_state', at: record.at, ...(record.prUrl ? { prUrl: record.prUrl } : {}) } : {},
      });
    });
  }

  // A person put it back in the pipeline: by is their login.
  async unblock(issue: number, by: string | null): Promise<boolean> {
    return this.on(issue, 'destrabe', async (trx, work) => {
      const user = by ? await this.userOf(trx, by) : null;
      await resolveBlock(trx, { ...this.ctx, onBehalfOf: user }, { type: 'work', id: work.id }, BLOCK_LABELED, { by: user });
    });
  }

  // The work's agent ran out of quota: the gate didn't let it start, or the
  // limit cut it halfway. prNumber: the PR whose run it was.
  async quotaWait(issue: number, error: AgentQuotaError, prNumber?: number): Promise<void> {
    await this.on(issue, 'la espera de cuota', async (trx, work) => {
      await blockOnQuota(
        trx,
        this.ctx,
        { type: 'work', id: work.id },
        {
          account: repoAccount().account,
          resource: repoAgentResource(),
          error,
          ...(prNumber !== undefined ? { change: refKey(this.deps.repo, prNumber) } : {}),
        },
      );
    });
  }

  // Whether it was written: false for a work the model doesn't have, or an error.
  private async on(issue: number, what: string, write: (trx: Querier, work: WorkRef) => Promise<void>): Promise<boolean> {
    try {
      const work = await this.work(issue);
      if (!work) {
        log.info(`modelo: ${this.deps.repo}#${issue} no está en el modelo; no anoto ${what}`);
        return false;
      }

      await this.deps.db.transaction().execute(async (trx) => {
        await write(trx, work);
        if (this.deps.reflect) await reflectWork(trx, { id: work.id, connectionId: work.connectionId, externalId: refKey(this.deps.repo, issue) });
      });

      return true;
    } catch (error) {
      log.error(`modelo: no se pudo anotar ${what} de ${this.deps.repo}#${issue}; lo corrige la importación`, error);
      return false;
    }
  }

  private async work(issue: number): Promise<WorkRef | null> {
    const found = await this.lookup(issue);
    if (found || !this.deps.importRepo || imported.has(this.deps.repo)) return found;

    imported.add(this.deps.repo);
    await this.deps.importRepo(this.deps.repo);

    return this.lookup(issue);
  }

  private async lookup(issue: number): Promise<WorkRef | null> {
    const row = await this.deps.db
      .selectFrom('external_refs')
      .innerJoin('works', 'works.id', 'external_refs.entity_id')
      .select(['works.id', 'works.project_id', 'external_refs.connection_id'])
      .where('external_refs.entity_type', '=', 'work')
      .where('external_refs.kind', '=', 'work')
      .where('external_refs.external_id', '=', refKey(this.deps.repo, issue))
      .executeTakeFirst();

    return row ? { id: row.id, projectId: row.project_id, connectionId: row.connection_id } : null;
  }

  private async changeId(trx: Querier, pr: number): Promise<string | null> {
    const row = await trx
      .selectFrom('external_refs')
      .select('entity_id')
      .where('entity_type', '=', 'change')
      .where('kind', '=', 'change')
      .where('external_id', '=', refKey(this.deps.repo, pr))
      .executeTakeFirst();

    return row?.entity_id ?? null;
  }

  private async createChange(trx: Querier, work: WorkRef, pr: SlicePr): Promise<string> {
    if (!work.projectId) throw new Error(`el trabajo ${work.id} no tiene proyecto`);

    const { id } = await trx
      .insertInto('changes')
      .values({ project_id: work.projectId, work_id: work.id, branch: pr.branch, state: 'open', draft: pr.draft, head_sha: pr.headSha ?? null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('external_refs')
      .values({
        entity_type: 'change',
        entity_id: id,
        connection_id: work.connectionId,
        kind: 'change',
        external_id: refKey(this.deps.repo, pr.number),
        url: pr.url,
      })
      .execute();
    await recordEvent(trx, this.ctx, { entity: { type: 'change', id }, kind: 'change.created', payload: { work: work.id, pr: pr.number } });

    return id;
  }

  private async refreshChange(trx: Querier, changeId: string, pr: SlicePr): Promise<void> {
    const row = await trx.selectFrom('changes').select(['draft', 'head_sha']).where('id', '=', changeId).executeTakeFirstOrThrow();
    const head = pr.headSha ?? row.head_sha;
    if (row.draft === pr.draft && row.head_sha === head) return;

    await trx.updateTable('changes').set({ draft: pr.draft, head_sha: head, updated_at: new Date().toISOString() }).where('id', '=', changeId).execute();
    await recordEvent(trx, this.ctx, { entity: { type: 'change', id: changeId }, kind: 'change.updated', payload: { draft: pr.draft, head } });
  }

  private async task(trx: Querier, work: WorkRef, index: number) {
    const task = await trx
      .selectFrom('tasks')
      .select(['id', 'change_id'])
      .where('work_id', '=', work.id)
      .where('position', '=', index + 1)
      .executeTakeFirst();
    if (!task) log.info(`modelo: ${this.deps.repo} trabajo ${work.id} no tiene la tarea ${index + 1}`);

    return task ?? null;
  }

  private async userOf(trx: Querier, login: string): Promise<string | null> {
    const row = await trx
      .selectFrom('identity_accounts')
      .select('user_id')
      .where('integration', '=', 'github')
      .where((eb) => eb(eb.fn('lower', ['login']), '=', login.toLowerCase()))
      .executeTakeFirst();

    return row?.user_id ?? null;
  }

  private async move(trx: Querier, work: WorkRef, to: 'ready' | 'in_progress' | 'done', label: string): Promise<void> {
    await this.guard(trx, work, () => moveWork(trx, this.ctx, work.id, to, { payload: { label } }), to);
  }

  // A move the state machine refuses is written as model.mismatch: the
  // tick did something the core wouldn't, and that's what the double
  // write is there to find.
  private async guard(trx: Querier, work: WorkRef, move: () => Promise<unknown>, to: string): Promise<void> {
    try {
      await move();
    } catch (error) {
      if (!(error instanceof InvalidMoveError)) throw error;

      log.info(`modelo: ${this.deps.repo} trabajo ${work.id}: ${error.message}`);
      await recordEvent(trx, this.ctx, {
        entity: { type: 'work', id: work.id },
        kind: 'model.mismatch',
        payload: { thing: error.thing, from: error.from, to },
      });
    }
  }
}

// Writes nothing, says nothing was written, and doesn't reflect.
const NONE = new Proxy({} as DoubleWrite, { get: (_, name) => (name === 'reflects' ? false : name === 'then' ? undefined : async () => false) });

// The double write of the active repo, or one that does nothing when its
// flag is off or there's no database.
export function doubleWrite(source = 'tick'): DoubleWrite {
  const entry = repoOrNull();
  if (!entry || !writeOn(entry)) return NONE;

  const db = getDb();
  if (!db) return NONE;

  return new DoubleWrite({
    db,
    repo: entry.productRepo,
    source,
    reflect: reflectOn(entry),
    // Loaded only then: the import reads GitHub and the whole configuration.
    importRepo: async (repo) => {
      const { runModelImport } = await import('./run.js');
      await runModelImport(db, { repo });
    },
  });
}

// Outside withActiveRepo there's no repo to write for.
function repoOrNull(): RepoEntry | null {
  try {
    return activeRepo();
  } catch {
    return null;
  }
}

// For tests: as if no repo had been imported by this process.
export function forgetImports(): void {
  imported.clear();
}
