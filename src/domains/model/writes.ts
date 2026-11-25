import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { AgentQuotaError } from '@platform/agents/errors.js';
import { repoAccount, repoAgentResource } from '@platform/agents/repo-agent.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb, type Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { log } from '@platform/logger.js';
import { withWorkReference } from '@platform/github/pr-body.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { ExternalWork, IssuesIntegration, WorkComment } from '@platform/integrations/contract/issues.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { SpecStatus } from '@platform/config/config.js';
import { getBlocks } from '@platform/state/local-state.js';
import { openBlock, resolveBlock } from '@domains/work/blocks.js';
import { recordEvent, type EventContext, type Querier } from '@domains/work/events.js';
import { moveChange, moveTask, moveWork, settleProgress } from '@domains/work/work.js';
import { isClosedWork } from '@domains/work/states.js';
import { enqueueWrite } from '@domains/outbox/outbox.js';
import { BLOCK_LABELED, NON_STOPPING_BLOCK_REASONS, refKey, refOfTarget, type WorkTarget } from './keys.js';
import { blockOnQuota } from './quota-blocks.js';
import { reflectWork, reflectWorkTasks, trackerRef } from './reflect.js';

// What the tick and the dashboard write of a work (#501, plan B, B2c): the
// model, and only the model. Each write goes through the core's state
// machines, in a transaction that also queues the work's reflection in the
// outbox (reflect.ts): the state labels and ronin:blocked go out from the
// model to the tracker, in every installation. What isn't reflected stays
// in the model only: the attempts, the runner that holds the work and the
// wait for the quota.
//
// What it writes:
// - The work's state: in progress is in review when every task still to
//   merge has its change open and out of draft (settleProgress). Blocked
//   isn't a state: the block is.
// - Its tasks (B3): the plan's, or the one task of a direct issue. The
//   tracker shows them as it can (GitHub Issues, as the checklist of the
//   description): each write queues them too, when they changed.
// - A slice's open PR: its change (created if the model doesn't have it,
//   with its draft and head) and the task in review; merged, both merged.
// - The attempts (the work's and each change's), and the runner that holds
//   the work.
// - The block a person acts on (`labeled`, today's ronin:blocked) and its
//   unblocking, and the block of a work whose agent had no quota
//   (`quota_exhausted`, quota-blocks.ts).
//
// A write that fails, fails its caller: the model is what decides, so the
// step is retried rather than left half written. A move the state machine
// doesn't allow throws InvalidMoveError. A work the model doesn't have yet
// (the issue of a spec the tick just made) brings an import of its repo
// first, once per work and process.

export interface ModelWritesDeps {
  db: Db;
  repo: string;
  // What writes it: the tick, the dashboard.
  source: string;
  // Runs the import of the repo, for a work the model doesn't have yet:
  // that issue's, which in personal mode is the only one it brings (#592).
  importRepo?: (repo: string, issue: number) => Promise<void>;
  // Whether the tracker of a connection shows a work's tasks (its
  // capabilities.tasks); without it, none does.
  showsTasks?: (connectionId: string) => Promise<boolean>;
  // The integrations of a connection, to open a work's change (B4).
  integrations?: {
    issues: (connectionId: string) => Promise<IssuesIntegration>;
    code: (connectionId: string) => Promise<CodeIntegration>;
  };
}

// The change a run opens for a task: its branch, already pushed, and what
// it says. `closes`: whether merging it finishes the work (a direct issue's
// one task), or it's only one of its slices.
export interface OpenTaskChange {
  branch: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  closes: boolean;
}

export interface SlicePr {
  number: number;
  url: string;
  branch: string;
  draft: boolean;
  headSha?: string | null;
}

// A task as the tick reads it: by its slice's index (0-based), merged or
// not, and its PR.
export interface ModelSlice {
  index: number;
  title: string;
  checked: boolean;
  prNumber: number | null;
}

interface WorkRef {
  id: string;
  projectId: string | null;
  connectionId: string;
  // Its issue's id in the tracker (owner/repo#N, ENG-12).
  externalId: string;
}

export type { WorkTarget } from './keys.js';

// How a person closes a work from the dashboard (B5c).
export type ClosedAs = 'done' | 'discarded';

// A runner keeps a work while it's being worked: in progress or in review,
// without a block that stops it.
const WORKING: WorkState[] = ['in_progress', 'in_review'];

const imported = new Set<string>();

export class ModelWrites {
  constructor(private readonly deps: ModelWritesDeps) {}

  private get ctx(): EventContext {
    return { source: this.deps.source };
  }

  // The state the tick moves the issue to.
  async state(target: WorkTarget, label: SpecStatus): Promise<void> {
    if (label === 'blocked') return this.blocked(target);

    await this.on(target, `estado ${label}`, async (trx, work) => {
      if (await this.closedBy(trx, work, `estado ${label}`)) return;
      if (label === 'ready') return void (await moveWork(trx, this.ctx, work.id, 'ready', { payload: { label } }));
      if (label === 'done') return void (await moveWork(trx, this.ctx, work.id, 'done', { payload: { label } }));

      const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
      if (!WORKING.includes(state)) await moveWork(trx, this.ctx, work.id, 'in_progress', { payload: { label } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // The plan's tasks, in order: one per slice, by position. A task already
  // there keeps its state and its change, and its title follows; one past
  // the plan's that never had a change goes.
  //
  // A planned work isn't a direct issue anymore, whatever its origin: a
  // portal request or an assigned issue that went through a /spec has its
  // slices, and each one is an implement-slice, not one fix-issue that
  // closes it all. The work keeps it in its options (`planned`).
  async planTasks(target: WorkTarget, titles: string[]): Promise<void> {
    await this.on(target, 'tareas', async (trx, work) => {
      await trx
        .updateTable('works')
        .set({ options: sql`options || '{"planned": true}'::jsonb` })
        .where('id', '=', work.id)
        .execute();

      const have = await trx.selectFrom('tasks').select(['id', 'position', 'title', 'change_id', 'state']).where('work_id', '=', work.id).execute();

      for (const [i, title] of titles.entries()) {
        const position = i + 1;
        const current = have.find((t) => t.position === position);
        if (!current) {
          await this.createTask(trx, work, position, title);
          continue;
        }
        if (current.title === title) continue;

        await trx.updateTable('tasks').set({ title, updated_at: new Date().toISOString() }).where('id', '=', current.id).execute();
        await recordEvent(trx, this.ctx, { entity: { type: 'task', id: current.id }, kind: 'task.updated', payload: { work: work.id, position } });
      }

      for (const extra of have.filter((t) => t.position > titles.length && t.change_id === null && t.state === 'pending')) {
        await trx.deleteFrom('tasks').where('id', '=', extra.id).execute();
        await recordEvent(trx, this.ctx, {
          entity: { type: 'task', id: extra.id },
          kind: 'task.removed',
          payload: { work: work.id, position: extra.position },
        });
      }
    });
  }

  // The one task of a direct issue (its fix), unless it has tasks already.
  async seedTask(target: WorkTarget, title: string): Promise<void> {
    await this.on(target, 'tarea', async (trx, work) => {
      const any = await trx.selectFrom('tasks').select('id').where('work_id', '=', work.id).executeTakeFirst();
      if (!any) await this.createTask(trx, work, 1, title);
    });
  }

  // The work's tasks, as the tick reads them.
  async slices(target: WorkTarget): Promise<ModelSlice[]> {
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se pueden leer sus tareas`);

    const rows = await this.deps.db
      .selectFrom('tasks')
      .leftJoin('external_refs as ref', (join) =>
        join.onRef('ref.entity_id', '=', 'tasks.change_id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
      )
      .select(['tasks.position', 'tasks.title', 'tasks.state', 'ref.external_id'])
      .where('tasks.work_id', '=', work.id)
      .orderBy('tasks.position')
      .execute();

    return rows.map((r) => ({
      index: r.position - 1,
      title: r.title,
      checked: r.state === 'merged',
      prNumber: r.external_id ? Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)) : null,
    }));
  }

  // A slice's open PR, as the tick reads it on every pass: its change
  // (created if the model doesn't have it, else its draft and head brought
  // up to date) and the task, in review.
  async slicePr(target: WorkTarget, index: number, pr: SlicePr): Promise<void> {
    await this.on(target, `pull request de la slice ${index + 1}`, async (trx, work) => {
      const existing = await this.changeId(trx, pr.number);
      const changeId = existing ?? (await this.createChange(trx, work, pr));
      if (existing) await this.refreshChange(trx, existing, pr);

      const task = await this.task(trx, work, index);
      if (!task) return;

      if (task.change_id !== changeId) {
        await trx.updateTable('tasks').set({ change_id: changeId, updated_at: new Date().toISOString() }).where('id', '=', task.id).execute();
      }
      await moveTask(trx, this.ctx, task.id, 'in_review', { payload: { pr: pr.number } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // Opens the change of a task through the code integration of the work's
  // workspace (B4), with the line its issues integration gives on top
  // ("Closes #12", "Fixes ENG-12"), and writes it in the model: the change,
  // and the task in review. Opening it again for the same branch is the
  // same change.
  async openChange(target: WorkTarget, index: number, input: OpenTaskChange): Promise<{ number: number; url: string }> {
    const opened = await this.openThroughCode(target, input);
    await this.slicePr(target, index, { number: opened.number, url: opened.url, branch: input.branch, draft: input.draft });
    await this.linkOpened(target, opened, input.title);

    return opened;
  }

  // The change of the work that's no task's (#501, B7b): a spec's PR. It
  // only links the work ("Parte de #12", "Part of ENG-12"): the spec merges
  // and the work goes on with its tasks. In the model it's the work's
  // change, with no task, as the import keeps a spec PR.
  async openWorkChange(target: WorkTarget, input: Omit<OpenTaskChange, 'closes'>): Promise<{ number: number; url: string }> {
    const opened = await this.openThroughCode(target, { ...input, closes: false });
    const pr: SlicePr = { number: opened.number, url: opened.url, branch: input.branch, draft: input.draft };
    await this.on(target, 'pull request del spec', async (trx, work) => {
      const existing = await this.changeId(trx, pr.number);
      if (existing) await this.refreshChange(trx, existing, pr);
      else await this.createChange(trx, work, pr);
    });
    await this.linkOpened(target, opened, input.title);

    return opened;
  }

  private async openThroughCode(target: WorkTarget, input: OpenTaskChange): Promise<{ number: number; url: string }> {
    const integrations = this.deps.integrations;
    if (!integrations) throw new Error('sin integraciones: no se puede abrir el cambio');
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se puede abrir su cambio`);

    const project = { repo: this.deps.repo };
    const issues = await integrations.issues(work.connectionId);
    const reference = await issues.changeReference({ connectionId: work.connectionId, kind: 'work', id: work.externalId }, { closes: input.closes, project });
    const code = await integrations.code(await this.codeConnection(this.deps.db, work));
    const ref = await code.openChange({
      project,
      branch: input.branch,
      base: input.base,
      title: input.title,
      body: withWorkReference(reference, input.body),
      draft: input.draft,
    });

    return { number: Number(ref.id.slice(ref.id.lastIndexOf('#') + 1)), url: ref.url ?? '' };
  }

  // A tracker that doesn't see the change on its own gets its link (B6d): Linear's attachment.
  private async linkOpened(target: WorkTarget, opened: { number: number; url: string }, title: string): Promise<void> {
    const integrations = this.deps.integrations!;
    const work = await this.work(target);
    if (!work || !opened.url) return;
    const issues = await integrations.issues(work.connectionId);
    if (!issues.linkChange) return;

    await this.on(target, 'enlace del cambio', async (trx, work) => {
      await enqueueWrite(trx, {
        connectionId: work.connectionId,
        operation: 'issues.linkChange',
        payload: { ref: { connectionId: work.connectionId, kind: 'work' as const, id: work.externalId }, url: opened.url, title },
        key: `link:${work.id}:${opened.number}`,
        onBehalfOf: null,
        concerns: { type: 'work', id: work.id },
      });
    });
  }

  // A slice's PR merged: the change and the task.
  async sliceMerged(target: WorkTarget, index: number, prNumber: number): Promise<void> {
    await this.on(target, `slice ${index + 1} mergeada`, async (trx, work) => {
      const changeId = await this.changeId(trx, prNumber);
      if (changeId) await moveChange(trx, this.ctx, changeId, 'merged');

      const task = await this.task(trx, work, index);
      if (task) await moveTask(trx, this.ctx, task.id, 'merged', { payload: { pr: prNumber } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // One more error in a row on the work (or none: reset); returns how many.
  async countAttempt(target: WorkTarget): Promise<number> {
    return this.on(target, 'intentos', async (trx, work) => {
      const { attempts } = await trx
        .updateTable('works')
        .set((eb) => ({ attempts: eb('attempts', '+', 1), updated_at: new Date().toISOString() }))
        .where('id', '=', work.id)
        .returning('attempts')
        .executeTakeFirstOrThrow();
      await recordEvent(trx, this.ctx, { entity: { type: 'work', id: work.id }, kind: 'work.attempts', payload: { attempts } });
      return attempts;
    });
  }

  async resetAttempts(target: WorkTarget): Promise<void> {
    await this.on(target, 'intentos', async (trx, work) => {
      const updated = await trx
        .updateTable('works')
        .set({ attempts: 0, updated_at: new Date().toISOString() })
        .where('id', '=', work.id)
        .where('attempts', '!=', 0)
        .executeTakeFirst();
      if (updated.numUpdatedRows > 0n)
        await recordEvent(trx, this.ctx, { entity: { type: 'work', id: work.id }, kind: 'work.attempts', payload: { attempts: 0 } });
    });
  }

  // One attempt more (or back, when the quota cut it before it ran) on a
  // slice's PR: fix-review, fix-e2e and the wait for its base count there.
  // Returns how many; 0 for a PR the model doesn't have.
  async countChangeAttempt(target: WorkTarget, prNumber: number, delta: 1 | -1): Promise<number> {
    return this.on(target, `intentos del pull request #${prNumber}`, async (trx) => {
      const changeId = await this.changeId(trx, prNumber);
      if (!changeId) return 0;

      const row = await trx
        .updateTable('changes')
        .set((eb) => ({ attempts: eb.fn('greatest', [eb('attempts', '+', delta), eb.lit(0)]), updated_at: new Date().toISOString() }))
        .where('id', '=', changeId)
        .returning('attempts')
        .executeTakeFirstOrThrow();
      await recordEvent(trx, this.ctx, { entity: { type: 'change', id: changeId }, kind: 'change.attempts', payload: { attempts: row.attempts } });
      return row.attempts;
    });
  }

  // Takes the work for this runner: whether it's its own now. Another
  // runner's stays its own.
  async claim(target: WorkTarget, runnerId: string): Promise<boolean> {
    return this.on(target, 'runner', async (trx, work) => {
      const row = await trx.selectFrom('works').select('runner_id').where('id', '=', work.id).forUpdate().executeTakeFirstOrThrow();
      if (row.runner_id === runnerId) return true;
      if (row.runner_id !== null) return false;

      await trx.updateTable('works').set({ runner_id: runnerId, updated_at: new Date().toISOString() }).where('id', '=', work.id).execute();
      await recordEvent(trx, this.ctx, { entity: { type: 'work', id: work.id }, kind: 'work.runner', payload: { runner: runnerId } });
      return true;
    });
  }

  // Lets it go once it's no longer being worked (blocked, done, discarded),
  // so another runner can take it when it comes back.
  async release(target: WorkTarget, runnerId: string): Promise<void> {
    await this.on(target, 'runner', async (trx, work) => {
      const updated = await trx
        .updateTable('works')
        .set({ runner_id: null, updated_at: new Date().toISOString() })
        .where('id', '=', work.id)
        .where('runner_id', '=', runnerId)
        .where(({ or, eb, exists, selectFrom }) =>
          or([
            eb('state', 'not in', WORKING),
            exists(
              selectFrom('blocks')
                .select('blocks.id')
                .whereRef('blocks.entity_id', '=', 'works.id')
                .where('blocks.entity_type', '=', 'work')
                .where('blocks.resolved_at', 'is', null)
                .where('blocks.reason', 'not in', NON_STOPPING_BLOCK_REASONS),
            ),
          ]),
        )
        .executeTakeFirst();
      if (updated.numUpdatedRows > 0n)
        await recordEvent(trx, this.ctx, { entity: { type: 'work', id: work.id }, kind: 'work.runner', payload: { runner: null } });
    });
  }

  // Blocked for a person: the block ronin:blocked shows, with the record
  // notifyBlocker kept (repo_state).
  async blocked(target: WorkTarget): Promise<void> {
    await this.on(target, 'bloqueo', async (trx, work) => {
      if (await this.closedBy(trx, work, 'bloqueo')) return;
      // What notifyBlocker kept, by the GitHub issue's number, or by the
      // key of another tracker's work (ENG-12).
      const key = typeof target === 'number' ? String(target) : (await trx.selectFrom('works').select('key').where('id', '=', work.id).executeTakeFirst())?.key;
      const record = key ? (await getBlocks())[key] : undefined;

      await openBlock(trx, this.ctx, {
        on: { type: 'work', id: work.id },
        reason: BLOCK_LABELED,
        detail: record?.reason ?? null,
        unblock: record ? { source: 'repo_state', at: record.at, ...(record.prUrl ? { prUrl: record.prUrl } : {}) } : {},
      });
    });
  }

  // A person put it back in the pipeline: by is their login. It's back in
  // progress.
  async unblock(target: WorkTarget, by: string | null): Promise<void> {
    await this.on(target, 'destrabe', async (trx, work) => {
      if (await this.closedBy(trx, work, 'destrabe')) return;
      const user = by ? await this.userOf(trx, by) : null;
      await resolveBlock(trx, { ...this.ctx, onBehalfOf: user }, { type: 'work', id: work.id }, BLOCK_LABELED, { by: user });

      const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
      if (!WORKING.includes(state)) await moveWork(trx, this.ctx, work.id, 'in_progress', { payload: { by } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // Delegated from the dashboard (B5c): ready, for the tick to start it
  // (discoverDelegatedIssues), as `by`. When ronin acts in the tracker with
  // an account of its own that can be assigned (a service account's token),
  // the tracker also shows it assigned to that account; an app (#610)
  // can't be, and the dev's own account in personal mode means nothing.
  async delegate(target: WorkTarget, by: string | null): Promise<void> {
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se pudo delegar`);
    const actor = this.deps.integrations
      ? await this.deps.integrations
          .issues(work.connectionId)
          .then((i) => i.actor)
          .catch((error: unknown) => {
            log.error(`modelo: no sé con qué cuenta escribe la conexión ${work.connectionId}; delego sin asignar`, error);
            return null;
          })
      : null;

    await this.on(target, 'delegación', async (trx, work) => {
      const user = by ? await this.userOf(trx, by) : null;
      await moveWork(trx, { ...this.ctx, onBehalfOf: user }, work.id, 'ready', { payload: { by } });
      if (actor?.profile !== 'service_account' || !actor.identity) return;

      const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };
      await enqueueWrite(trx, {
        connectionId: work.connectionId,
        operation: 'issues.assign',
        payload: { ref, who: actor.identity },
        key: `assign:${work.id}:${actor.identity.id}`,
        onBehalfOf: user,
        concerns: { type: 'work', id: work.id },
      });
    });
  }

  // A spec's milestone (#772): the tracker shows `shown` (In Progress while
  // it's talked over, In Review with its pull request) without moving the
  // work, which waits for its spec as before, and ronin assigned to it or
  // not, as delegate() does. Stopped, `shown` is null: the work's own state
  // again, unassigned.
  async specMilestone(target: WorkTarget, shown: WorkState | null, opts: { assign: boolean }): Promise<void> {
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se pudo anotar el spec`);
    const actor = this.deps.integrations
      ? await this.deps.integrations
          .issues(work.connectionId)
          .then((i) => i.actor)
          .catch(() => null)
      : null;
    const reflected = { id: work.id, connectionId: work.connectionId, externalId: work.externalId };

    await this.deps.db.transaction().execute(async (trx) => {
      await reflectWork(trx, reflected, shown ?? undefined);
      if (actor?.profile !== 'service_account' || !actor.identity) return;

      const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };
      const who = opts.assign ? actor.identity : null;
      await enqueueWrite(trx, {
        connectionId: work.connectionId,
        operation: 'issues.assign',
        payload: { ref, who },
        key: `spec-assign:${work.id}:${who ? 'ronin' : 'none'}:${Date.now()}`,
        onBehalfOf: null,
        concerns: { type: 'work', id: work.id },
      });
    });
  }

  // Closed by a person from the dashboard (B5c): done or discarded, its
  // blocks resolved and its runner let go, as `by`. The tracker reflects it
  // (closed, as completed or not planned); its open changes stay open. A run
  // still on it finishes, and what it writes of the work's state after
  // that is left out (closedBy).
  async close(target: WorkTarget, as: ClosedAs, by: string | null): Promise<void> {
    await this.on(target, as === 'done' ? 'cierre como hecho' : 'descarte', async (trx, work) => {
      const user = by ? await this.userOf(trx, by) : null;
      const ctx = { ...this.ctx, onBehalfOf: user };
      const open = await trx
        .selectFrom('blocks')
        .select('reason')
        .where('entity_type', '=', 'work')
        .where('entity_id', '=', work.id)
        .where('resolved_at', 'is', null)
        .execute();
      for (const { reason } of open) await resolveBlock(trx, ctx, { type: 'work', id: work.id }, reason, { by: user, payload: { closed: as } });

      await moveWork(trx, ctx, work.id, as, { payload: { by } });
      await trx.updateTable('works').set({ runner_id: null }).where('id', '=', work.id).where('runner_id', 'is not', null).execute();
    });
  }

  // Done once every task of the work is merged (or discarded), right when
  // the merge of its last change is seen: with its issue still open, or
  // closed outside by that merge (a Linear issue its integration closed
  // on "Fixes ENG-12"), so it doesn't wait for the next pass's sweep. Its
  // blocks resolve, its runner lets it go, and its reflection closes the
  // issue if it's still open. Returns the work's id when it finished it.
  async finishMerged(target: WorkTarget): Promise<string | null> {
    return this.on(target, 'cierre por merge', async (trx, work) => {
      const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
      if (!WORKING.includes(state)) return null;

      const tasks = await trx.selectFrom('tasks').select('state').where('work_id', '=', work.id).execute();
      if (tasks.length === 0 || tasks.some((t) => t.state !== 'merged' && t.state !== 'discarded')) return null;

      const open = await trx
        .selectFrom('blocks')
        .select('reason')
        .distinct()
        .where('entity_type', '=', 'work')
        .where('entity_id', '=', work.id)
        .where('resolved_at', 'is', null)
        .execute();
      for (const { reason } of open) await resolveBlock(trx, this.ctx, { type: 'work', id: work.id }, reason, { payload: { merged: true } });

      await moveWork(trx, this.ctx, work.id, 'done', { payload: { merged: true } });
      await trx.updateTable('works').set({ runner_id: null }).where('id', '=', work.id).where('runner_id', 'is not', null).execute();

      return work.id;
    });
  }

  // The work's agent ran out of quota: the gate didn't let it start, or the
  // limit cut it halfway. prNumber: the PR whose run it was.
  async quotaWait(target: WorkTarget, error: AgentQuotaError, prNumber?: number): Promise<void> {
    await this.on(target, 'la espera de cuota', async (trx, work) => {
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

  // The reason of an open block that stops the planner on the work (not
  // the quota's nor a missing responsible), or null. The tick's list of
  // works already leaves those out, but not one it started in the same pass
  // and that was closed outside meanwhile (B6d).
  async stopped(target: WorkTarget): Promise<string | null> {
    const work = await this.lookup(target);
    if (!work) return null;
    const block = await this.deps.db
      .selectFrom('blocks')
      .select('reason')
      .where('entity_type', '=', 'work')
      .where('entity_id', '=', work.id)
      .where('resolved_at', 'is', null)
      .where('reason', 'not in', NON_STOPPING_BLOCK_REASONS)
      .executeTakeFirst();

    return block?.reason ?? null;
  }

  // A comment of ronin's on the work's issue, through its issues
  // integration (#501, B6a): what an agent says on a work of any tracker.
  // The same text on the same work is written once.
  async comment(target: WorkTarget, body: string): Promise<{ url?: string }> {
    const { work, issues } = await this.issuesOf(target, 'comentar');
    const key = `comment:${work.id}:${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;
    const ref = await issues.comment({ connectionId: work.connectionId, kind: 'work', id: work.externalId }, body, key);

    return ref.url ? { url: ref.url } : {};
  }

  // What an agent reads of a work of another tracker before working on it
  // (#501, B6a): its issue there and the last comments. On GitHub Issues it
  // reads them itself, with gh.
  async conversation(target: WorkTarget, last = 30): Promise<{ work: ExternalWork; comments: WorkComment[] }> {
    const { work, issues } = await this.issuesOf(target, 'leer');
    const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };

    return { work: await issues.get(ref), comments: await issues.comments(ref, { last }) };
  }

  // The work whose change a PR of the repo is (#501, B7c): a spec's, on any
  // tracker. null when the model has no such change, or it's no work's.
  async workOfChange(prNumber: number): Promise<{ workId: string; ref: ExternalRef; key: string; url: string | null } | null> {
    const row = await this.deps.db
      .selectFrom('external_refs as c')
      .innerJoin('changes', 'changes.id', 'c.entity_id')
      .innerJoin('works', 'works.id', 'changes.work_id')
      .innerJoin('external_refs as w', (join) => join.onRef('w.entity_id', '=', 'works.id').on('w.entity_type', '=', 'work').on('w.kind', '=', 'work'))
      .select(['works.id', 'works.key', 'w.connection_id', 'w.external_id', 'w.url'])
      .where('c.entity_type', '=', 'change')
      .where('c.kind', '=', 'change')
      .where('c.external_id', '=', refKey(this.deps.repo, prNumber))
      .executeTakeFirst();
    if (!row) return null;

    return { workId: row.id, ref: { connectionId: row.connection_id, kind: 'work', id: row.external_id }, key: row.key ?? row.external_id, url: row.url };
  }

  // A merged spec's links at the end of its work's issue (#501, B7c), on
  // any tracker: under "## Spec", once. Returns the issue's description as
  // it stays, which is where a later plan reads the spec's files from.
  async addSpecLinks(target: WorkTarget, links: string): Promise<string> {
    const { work, issues } = await this.issuesOf(target, 'escribir en');
    const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };
    const body = (await issues.get(ref)).body.trimEnd();
    if (body.includes(links.trim())) return body;

    const next = `${body ? `${body}\n\n` : ''}## Spec\n\n${links.trim()}\n`;
    await issues.updateBody(ref, next);
    return next;
  }

  private async issuesOf(target: WorkTarget, what: string): Promise<{ work: WorkRef; issues: IssuesIntegration }> {
    const integrations = this.deps.integrations;
    if (!integrations) throw new Error(`sin integraciones: no se puede ${what} el issue`);
    const found = await this.work(target);
    if (!found) throw new Error(`${this.named(target)} no está en el modelo: no se puede ${what} su issue`);

    // Its issue on the workspace's tracker (#713): the GitHub issue of a
    // workspace on Linear isn't the tracker's. Without one there, the one
    // it was asked for.
    const tracker = await trackerRef(this.deps.db, { id: found.id, connectionId: found.connectionId, externalId: found.externalId });
    const work = tracker ? { ...found, connectionId: tracker.connectionId, externalId: tracker.externalId } : found;

    return { work, issues: await integrations.issues(work.connectionId) };
  }

  private async on<T>(target: WorkTarget, what: string, write: (trx: Querier, work: WorkRef) => Promise<T>): Promise<T> {
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se pudo anotar ${what}`);

    // Not knowing it doesn't stop the write: the next one queues the tasks,
    // as they're compared with the ones queued last.
    const showsTasks = this.deps.showsTasks
      ? await this.deps.showsTasks(work.connectionId).catch((error: unknown) => {
          log.error(`modelo: no sé si la conexión ${work.connectionId} muestra tareas`, error);
          return false;
        })
      : false;

    return this.deps.db.transaction().execute(async (trx) => {
      const result = await write(trx, work);
      const reflected = { id: work.id, connectionId: work.connectionId, externalId: work.externalId };
      await reflectWork(trx, reflected);
      if (showsTasks) await reflectWorkTasks(trx, reflected);
      return result;
    });
  }

  // Whether the work is already done or discarded: a person closed it
  // (close) while a run was on it, and what the run writes after that of
  // its state doesn't open it again.
  private async closedBy(trx: Querier, work: WorkRef, what: string): Promise<boolean> {
    const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
    if (!isClosedWork(state)) return false;

    log.info(`modelo: ${work.externalId} ya está cerrado (${state}); no anoto ${what}`);
    return true;
  }

  private named(target: WorkTarget): string {
    return typeof target === 'number' ? refKey(this.deps.repo, target) : target.id;
  }

  // A work of another tracker comes by its issue there, which the import
  // never brings: it's in the model or it isn't.
  private async work(target: WorkTarget): Promise<WorkRef | null> {
    if (typeof target !== 'number') return this.lookup(target);

    const issue = target;
    const found = await this.lookup(issue);
    const key = refKey(this.deps.repo, issue);
    if (found || !this.deps.importRepo || imported.has(key)) return found;

    imported.add(key);
    log.info(`modelo: ${key} todavía no está en el modelo; importo ${this.deps.repo}`);
    await this.deps.importRepo(this.deps.repo, issue);

    return this.lookup(issue);
  }

  private async lookup(target: WorkTarget): Promise<WorkRef | null> {
    let query = this.deps.db
      .selectFrom('external_refs')
      .innerJoin('works', 'works.id', 'external_refs.entity_id')
      .select(['works.id', 'works.project_id', 'external_refs.connection_id', 'external_refs.external_id'])
      .where('external_refs.entity_type', '=', 'work')
      .where('external_refs.kind', '=', 'work');
    const { connectionId, externalId } = refOfTarget(this.deps.repo, target);
    query = query.where('external_refs.external_id', '=', externalId);
    if (connectionId) query = query.where('external_refs.connection_id', '=', connectionId);
    const row = await query.executeTakeFirst();

    return row ? { id: row.id, projectId: row.project_id, connectionId: row.connection_id, externalId: row.external_id } : null;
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

  // The code connection of the work's workspace; the work's own when its
  // workspace has none (GitHub Issues and its code are one connection).
  private async codeConnection(db: Querier, work: WorkRef): Promise<string> {
    if (!work.projectId) return work.connectionId;

    const row = await db
      .selectFrom('projects')
      .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
      .select('workspaces.code_connection_id')
      .where('projects.id', '=', work.projectId)
      .executeTakeFirst();

    return row?.code_connection_id ?? work.connectionId;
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
        connection_id: await this.codeConnection(trx, work),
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

  private async createTask(trx: Querier, work: WorkRef, position: number, title: string): Promise<void> {
    const { id } = await trx
      .insertInto('tasks')
      .values({ work_id: work.id, position, title, state: 'pending', change_id: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await recordEvent(trx, this.ctx, { entity: { type: 'task', id }, kind: 'task.created', payload: { work: work.id, position, state: 'pending' } });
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
}

// The writes of the active repo. Without a database ronin doesn't take
// work (B2a), so there's nothing to write without one.
export function modelWrites(source = 'tick'): ModelWrites {
  const db = getDb();
  if (!db) throw new Error('sin base de datos: ronin no trabaja issues sin su modelo');

  return new ModelWrites({
    db,
    repo: activeRepo().productRepo,
    source,
    // Loaded only then: the import reads GitHub and the whole configuration.
    importRepo: async (repo, issue) => {
      const { runModelImport } = await import('./run.js');
      await runModelImport(db, { repo, adopt: [issue] });
    },
    showsTasks,
    integrations: {
      issues: (id) => registry().then((r) => r.resolve(id, 'issues')),
      code: (id) => registry().then((r) => r.resolve(id, 'code')),
    },
  });
}

// For tests: as if no work had been imported by this process.
export function forgetImports(): void {
  imported.clear();
}

// Loaded only when used: the registry reads the whole configuration.
async function registry() {
  return (await import('@platform/integrations/registry/registry.js')).connectionRegistry();
}

// Whether a connection's tracker shows tasks, once per connection and process.
const shown = new Map<string, Promise<boolean>>();

function showsTasks(connectionId: string): Promise<boolean> {
  let known = shown.get(connectionId);
  if (!known) {
    known = registry()
      .then((r) => r.resolve(connectionId, 'issues'))
      .then((issues) => issues.capabilities.tasks !== 'none');
    // A connection that can't be built now is asked again next time.
    known.catch(() => shown.delete(connectionId));
    shown.set(connectionId, known);
  }

  return known;
}
