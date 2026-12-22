import { createHash } from 'node:crypto';
import type { AgentQuotaError } from '@platform/agents/errors.js';
import { repoAccount, repoAgentResource } from '@platform/agents/repo-agent.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { log } from '@platform/logger.js';
import type { ExternalWork, IssuesIntegration, WorkComment } from '@platform/integrations/contract/issues.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { getBlocks } from '@platform/state/local-state.js';
import { blockDetail } from './block-detail.js';
import { openBlock, resolveBlock } from '@domains/model/work/blocks.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { moveChange, moveTask, moveWork, settleProgress } from '@domains/model/work/work.js';
import { BLOCK_LABELED, refKey } from './keys.js';
import type { WorkTarget, TickState, ClosedAs, ModelSlice, ModelWritesDeps, OpenTaskChange, SlicePr, WorkPause, WorkRef, WorkTechnical } from './types.js';
import { blockOnQuota } from './quota-blocks.js';
import { reflectWork, reflectWorkTasks } from './reflect.js';
import {
  addChangeAttempts,
  claimRunner,
  closeWork,
  finishIfMerged,
  incrementWorkAttempts,
  markPlanned,
  readSlices,
  releaseRunner,
  resetWorkAttempts,
  setTechnical,
  pauseOf,
  setPaused,
  startAwaitingPlan,
  stoppingBlock,
  syncPlanTasks,
  type PlanSlices,
  technicalOf,
} from './writes-steps.js';
import { changeIdOf, closeChange, closedBy, createChange, createTask, lookupWork, refreshChange, taskAt, userOf, workOfChange } from './writes-rows.js';
import {
  appendSpecLinks,
  type SpecToPlace,
  enqueueDelegatedAssign,
  enqueueLinkChange,
  onTracker,
  openThroughCode,
  registry,
  showsTasks,
  writeSpecMilestone,
} from './writes-tracker.js';
import { WORKING } from './constants.js';
import { writeWorkBase } from './work-base.js';
import { keepContext } from './work-context.js';
import { writeWorkRun, type RunChoice } from './work-run.js';

// What the tick and the dashboard write of a work (#501, plan B, B2c): the
// model, and only the model. Each write goes through the core's state
// machines, in a transaction that also queues the work's reflection in the
// outbox (reflect.ts): the state and the block go out from the model to
// the tracker, in every installation, as the tracker can show them. What isn't reflected stays
// in the model only: the attempts, the runner that holds the work and the
// wait for the quota.
//
// What it writes:
// - The work's state: in progress is in review when every task still to
//   merge has its change open and out of draft (settleProgress). Blocked
//   isn't a state: the block is.
// - Its tasks (B3): the plan's, or the one task of a direct issue. The tracker shows them as it
//   can (GitHub Issues, as the checklist of the description): each write queues them too, when they changed.
// - A slice's open PR: its change (created if the model doesn't have it,
//   with its draft and head) and the task in review; merged, both merged.
// - The attempts (the work's and each change's), and the runner that holds the work.
// - The block a person acts on (`labeled`, it was ronin:blocked) and its unblocking, and the
//   block of a work whose agent had no quota (`quota_exhausted`, quota-blocks.ts).
// - Its pause, which a person puts and takes away (#973).
//
// A write that fails, fails its caller: the model is what decides, so the step is retried rather
// than left half written. A move the state machine doesn't allow throws InvalidMoveError. A work
// the model doesn't have isn't written: it never entered it (#838).

export type { ClosedAs, ModelSlice, ModelWritesDeps, OpenTaskChange, SlicePr, WorkTarget } from './types.js';

export class ModelWrites {
  constructor(private readonly deps: ModelWritesDeps) {}

  private get ctx(): EventContext {
    return { source: this.deps.source };
  }

  // The state the tick moves the issue to.
  async state(target: WorkTarget, label: TickState): Promise<void> {
    if (label === 'blocked') return this.blocked(target);

    await this.on(target, `estado ${label}`, async (trx, work) => {
      if (await closedBy(trx, work, `estado ${label}`)) return;
      if (label === 'ready') return void (await moveWork(trx, this.ctx, work.id, 'ready', { payload: { label } }));
      if (label === 'done') return void (await moveWork(trx, this.ctx, work.id, 'done', { payload: { label } }));

      const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
      if (!WORKING.includes(state)) await moveWork(trx, this.ctx, work.id, 'in_progress', { payload: { label } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // A plan was asked for: its tasks from before without a change go.
  async awaitPlan(target: WorkTarget): Promise<void> {
    await this.on(target, 'la espera del plan', (trx, work) => startAwaitingPlan(trx, this.ctx, work));
  }

  // The plan's tasks, with their detail (#1002). `planned`: not a direct issue anymore, each is an implement-slice.
  async planTasks(target: WorkTarget, slices: PlanSlices): Promise<void> {
    await this.on(target, 'tareas', (trx, work) => syncPlanTasks(trx, this.ctx, work, slices));
  }

  // The technical proposal a run left before the code (#839).
  async propose(target: WorkTarget, technical: WorkTechnical): Promise<void> {
    await this.on(target, 'la propuesta técnica', (trx, work) => setTechnical(trx, this.ctx, work, technical));
  }

  async technical(target: WorkTarget): Promise<WorkTechnical | null> {
    const work = await this.work(target);

    return work ? technicalOf(this.deps.db, work.id) : null;
  }

  // The one task of a direct issue (its fix), unless it has tasks already.
  async seedTask(target: WorkTarget, title: string): Promise<void> {
    await this.on(target, 'tarea', async (trx, work) => {
      const any = await trx.selectFrom('tasks').select('id').where('work_id', '=', work.id).executeTakeFirst();
      if (!any) await createTask(trx, this.ctx, work, 1, title);
    });
  }

  // The work's tasks, as the tick reads them.
  async slices(target: WorkTarget): Promise<ModelSlice[]> {
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se pueden leer sus tareas`);

    return readSlices(this.deps.db, work.id);
  }

  // A slice's open PR, as the tick reads it on every pass: its change
  // (created if the model doesn't have it, else its draft and head brought
  // up to date) and the task, in review.
  async slicePr(target: WorkTarget, index: number, pr: SlicePr): Promise<void> {
    await this.on(target, `pull request de la parte ${index + 1}`, async (trx, work) => {
      const existing = await changeIdOf(trx, this.deps.repo, pr.number);
      const changeId = existing ?? (await createChange(trx, this.ctx, this.deps.repo, work, pr));
      if (existing) await refreshChange(trx, this.ctx, existing, pr);

      const task = await taskAt(trx, this.deps.repo, work, index);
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
      const existing = await changeIdOf(trx, this.deps.repo, pr.number);
      if (existing) await refreshChange(trx, this.ctx, existing, pr);
      else await createChange(trx, this.ctx, this.deps.repo, work, pr);
    });
    await this.linkOpened(target, opened, input.title);

    return opened;
  }

  private async openThroughCode(target: WorkTarget, input: OpenTaskChange): Promise<{ number: number; url: string }> {
    const integrations = this.deps.integrations;
    if (!integrations) throw new Error('sin integraciones: no se puede abrir el cambio');
    const work = await this.work(target);
    if (!work) throw new Error(`${this.named(target)} no está en el modelo: no se puede abrir su cambio`);

    return openThroughCode(integrations, this.deps.db, this.deps.repo, work, input);
  }

  // A tracker that doesn't see the change on its own gets its link (B6d): Linear's attachment.
  private async linkOpened(target: WorkTarget, opened: { number: number; url: string }, title: string): Promise<void> {
    const integrations = this.deps.integrations!;
    const work = await this.work(target);
    if (!work || !opened.url) return;
    const issues = await integrations.issues(work.connectionId);
    if (!issues.linkChange) return;

    await this.on(target, 'enlace del cambio', (trx, work) => enqueueLinkChange(trx, work, opened, title));
  }

  // A slice's PR merged: the change and the task.
  async sliceMerged(target: WorkTarget, index: number, prNumber: number): Promise<void> {
    await this.on(target, `parte ${index + 1} mergeada`, async (trx, work) => {
      const changeId = await changeIdOf(trx, this.deps.repo, prNumber);
      if (changeId) await moveChange(trx, this.ctx, changeId, 'merged');

      const task = await taskAt(trx, this.deps.repo, work, index);
      if (task) await moveTask(trx, this.ctx, task.id, 'merged', { payload: { pr: prNumber } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // The work's own change (a spec's PR, openWorkChange) merged or closed
  // without merging: so the model doesn't keep it open for good (#772).
  async workChangeEnded(target: WorkTarget, prNumber: number, merged: boolean): Promise<void> {
    await this.on(target, `pull request #${prNumber} ${merged ? 'mergeado' : 'cerrado'}`, async (trx) => {
      if (!merged) return closeChange(trx, this.ctx, this.deps.repo, prNumber);
      const changeId = await changeIdOf(trx, this.deps.repo, prNumber);
      if (changeId) await moveChange(trx, this.ctx, changeId, 'merged');
    });
  }

  // A slice's PR closed without merging: its change, for whoever follows the work (a portal request, #838).
  async sliceClosed(target: WorkTarget, prNumber: number): Promise<void> {
    await this.on(target, `pull request #${prNumber} cerrado`, (trx) => closeChange(trx, this.ctx, this.deps.repo, prNumber));
  }

  // One more error in a row on the work (or none: reset); returns how many.
  async countAttempt(target: WorkTarget): Promise<number> {
    return this.on(target, 'intentos', (trx, work) => incrementWorkAttempts(trx, this.ctx, work));
  }

  async resetAttempts(target: WorkTarget): Promise<void> {
    await this.on(target, 'intentos', (trx, work) => resetWorkAttempts(trx, this.ctx, work));
  }

  // One attempt more (or back, when the quota cut it before it ran) on a
  // slice's PR: fix-review, fix-e2e and the wait for its base count there.
  // Returns how many; 0 for a PR the model doesn't have.
  async countChangeAttempt(target: WorkTarget, prNumber: number, delta: 1 | -1): Promise<number> {
    return this.on(target, `intentos del pull request #${prNumber}`, async (trx) => {
      const changeId = await changeIdOf(trx, this.deps.repo, prNumber);
      if (!changeId) return 0;

      return addChangeAttempts(trx, this.ctx, changeId, delta);
    });
  }

  // Takes the work for this runner: whether it's its own now. Another
  // runner's stays its own.
  async claim(target: WorkTarget, runnerId: string): Promise<boolean> {
    return this.on(target, 'runner', (trx, work) => claimRunner(trx, this.ctx, work, runnerId));
  }

  // Lets it go once it's no longer being worked (blocked, done, discarded), for another runner to take it later.
  async release(target: WorkTarget, runnerId: string): Promise<void> {
    await this.on(target, 'runner', (trx, work) => releaseRunner(trx, this.ctx, work, runnerId));
  }

  // Blocked for a person: the block the tablero shows (it was ronin:blocked), with the record
  // notifyBlocker kept (repo_state).
  async blocked(target: WorkTarget): Promise<void> {
    await this.on(target, 'bloqueo', async (trx, work) => {
      if (await closedBy(trx, work, 'bloqueo')) return;
      // What notifyBlocker kept, by the GitHub issue's number or another tracker's key (ENG-12).
      const key = typeof target === 'number' ? String(target) : (await trx.selectFrom('works').select('key').where('id', '=', work.id).executeTakeFirst())?.key;
      const record = key ? (await getBlocks())[key] : undefined;

      await openBlock(trx, this.ctx, {
        on: { type: 'work', id: work.id },
        reason: BLOCK_LABELED,
        cause: record?.cause ?? null,
        detail: record ? blockDetail(record) : null,
        unblock: record ? { source: 'repo_state', at: record.at, ...(record.prUrl ? { prUrl: record.prUrl } : {}) } : {},
      });
    });
  }

  // A person put it back in the pipeline, with what they answered (#1189): it's back in progress.
  async unblock(target: WorkTarget, by: string | null, answer?: string): Promise<void> {
    await this.on(target, 'destrabe', async (trx, work) => {
      if (await closedBy(trx, work, 'destrabe')) return;
      const user = by ? await userOf(trx, by) : null;
      await resolveBlock(trx, { ...this.ctx, onBehalfOf: user }, { type: 'work', id: work.id }, BLOCK_LABELED, { by: user, payload: { answer } });

      const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
      if (!WORKING.includes(state)) await moveWork(trx, this.ctx, work.id, 'in_progress', { payload: { by } });
      await settleProgress(trx, this.ctx, work.id);
    });
  }

  // Delegated from the dashboard (B5c): ready, for the tick to start it (discoverDelegatedIssues), as `by`.
  // When ronin acts in the tracker with an account of its own that can be assigned (a service account's token), the
  // tracker also shows it assigned to it; an app (#610) can't be, and the dev's own in personal mode means nothing.
  // With `base`, it starts from that branch (#1040); `context`, what was agreed.
  async delegate(target: WorkTarget, by: string | null, opts: { base?: string; run?: RunChoice; context?: string } = {}): Promise<void> {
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
      const user = by ? await userOf(trx, by) : null;
      await moveWork(trx, { ...this.ctx, onBehalfOf: user }, work.id, 'ready', { payload: { by, ...(opts.base ? { base: opts.base } : {}) } });
      await writeWorkBase(trx, work.id, opts.base ? { branch: opts.base } : null).then(() => writeWorkRun(trx, work.id, opts.run));
      if (opts.context) await keepContext(trx, work, { text: opts.context, by }, user);
      await enqueueDelegatedAssign(trx, work, actor, user);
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

    await writeSpecMilestone(this.deps.db, work, shown, opts, actor);
  }

  // Closed by a person from the dashboard (B5c): done or discarded, its
  // blocks resolved and its runner let go, as `by`. The tracker reflects it
  // (closed, as completed or not planned); its open changes stay open. A run
  // still on it finishes, and what it writes of the work's state after
  // that is left out (closedBy).
  async close(target: WorkTarget, as: ClosedAs, by: string | null): Promise<void> {
    await this.on(target, as === 'done' ? 'cierre como hecho' : 'descarte', async (trx, work) => {
      const user = by ? await userOf(trx, by) : null;
      await closeWork(trx, { ...this.ctx, onBehalfOf: user }, work, as, by, user);
    });
  }

  // Paused by a person from the dashboard, with why, or resumed: null (#973).
  async pause(target: WorkTarget, by: string | null, pause: { reason?: string } | null): Promise<void> {
    await this.on(target, pause ? 'la pausa' : 'la reanudación', async (trx, work) => {
      const user = by ? await userOf(trx, by) : null;
      await setPaused(trx, { ...this.ctx, onBehalfOf: user }, work, pause ? { by, at: new Date().toISOString(), ...pause } : null, by);
    });
  }

  async paused(target: WorkTarget): Promise<WorkPause | null> {
    const work = await this.work(target);

    return work ? pauseOf(this.deps.db, work.id) : null;
  }

  // Done once every task of the work is merged (or discarded), right when
  // the merge of its last change is seen: with its issue still open, or
  // closed outside by that merge (a Linear issue its integration closed
  // on "Fixes ENG-12"), so it doesn't wait for the next pass's sweep. Its
  // blocks resolve, its runner lets it go, and its reflection closes the
  // issue if it's still open. Returns the work's id when it finished it.
  async finishMerged(target: WorkTarget): Promise<string | null> {
    return this.on(target, 'cierre por merge', (trx, work) => finishIfMerged(trx, this.ctx, work));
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
          resource: error.resource ?? repoAgentResource(),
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
    const work = await lookupWork(this.deps.db, this.deps.repo, target);
    if (!work) return null;

    return stoppingBlock(this.deps.db, work.id);
  }

  // A comment of ronin's on the work's issue, through its issues integration (#501, B6a):
  // what an agent says on a work of any tracker. The same text on the same work is written once.
  async comment(target: WorkTarget, body: string): Promise<{ url?: string }> {
    const { work, issues } = await this.issuesOf(target, 'comentar');
    const key = `comment:${work.id}:${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;
    const ref = await issues.comment({ connectionId: work.connectionId, kind: 'work', id: work.externalId }, body, key);

    return ref.url ? { url: ref.url } : {};
  }

  // What an agent reads of a work of another tracker before working on it (#501, B6a): its
  // issue there and the last comments. On GitHub Issues it reads them itself, with gh.
  async conversation(target: WorkTarget, last = 30): Promise<{ work: ExternalWork; comments: WorkComment[] }> {
    const { work, issues } = await this.issuesOf(target, 'leer');
    const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };

    return { work: await issues.get(ref), comments: await issues.comments(ref, { last }) };
  }

  // The work whose change a PR of the repo is (#501, B7c): a spec's, on any tracker; or null.
  workOfChange(prNumber: number): Promise<{ workId: string; ref: ExternalRef; key: string; url: string | null } | null> {
    return workOfChange(this.deps.db, this.deps.repo, prNumber);
  }

  // A merged spec's links at the end of its work's issue, once, after its project or epic (#501 B7c, #1141 `place`): the work goes by its spec from now on. Returns the issue's description.
  async addSpecLinks(target: WorkTarget, links: string, place?: SpecToPlace): Promise<string> {
    const { work, issues } = await this.issuesOf(target, 'escribir en');
    await markPlanned(this.deps.db, work.id);

    return appendSpecLinks(issues, { connectionId: work.connectionId, kind: 'work', id: work.externalId }, links, place);
  }

  private async issuesOf(target: WorkTarget, what: string): Promise<{ work: WorkRef; issues: IssuesIntegration }> {
    const integrations = this.deps.integrations;
    if (!integrations) throw new Error(`sin integraciones: no se puede ${what} el issue`);
    const found = await this.work(target);
    if (!found) throw new Error(`${this.named(target)} no está en el modelo: no se puede ${what} su issue`);

    return onTracker(integrations, this.deps.db, found);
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

  private named(target: WorkTarget): string {
    return typeof target === 'number' ? refKey(this.deps.repo, target) : target.id;
  }

  // A work is in the model or it isn't (#838): the request's and the
  // spec's issues enter it when they're made, and an issue someone hands
  // to ronin when they delegate it (tracker-work.ts). Nothing brings it later.
  private async work(target: WorkTarget): Promise<WorkRef | null> {
    return lookupWork(this.deps.db, this.deps.repo, target);
  }
}

// The writes of the active repo.
export function modelWrites(source = 'tick'): ModelWrites {
  const db = getDb();

  return new ModelWrites({
    db,
    repo: activeRepo().productRepo,
    source,
    showsTasks,
    integrations: {
      issues: (id) => registry().then((r) => r.resolve(id, 'issues')),
      code: (id) => registry().then((r) => r.resolve(id, 'code')),
    },
  });
}
