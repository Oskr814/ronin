import { sql } from 'kysely';
import type { WorkOrigin, WorkState } from '@platform/db/schema.js';
import { openBlock, resolveBlock } from '@domains/work/blocks.js';
import { BLOCK_LABELED, IMPORT_BLOCK_REASONS, type MappedBlock, type MappedRepo } from './mapping.js';
import { canonical, changedFields, same, type Recorder } from './recorder.js';

// The comparison and the import of one project (#501, §8 step 1): what
// GitHub says (mapping.ts) against what the model has, each difference
// noted, and the model made to say the same. Works, changes and their
// issue and PR are found by their external ref, so a second pass finds
// what the first one wrote and, with nothing new, writes nothing.

// `drift`: GitHub moved since the last pass (the model catches up, as
// expected while only the import writes it). `mismatch`: GitHub didn't move
// and the model says otherwise, or the model can't say what GitHub does
// (an unknown label, a slice's PR that doesn't exist).
export type DiffClass = 'drift' | 'mismatch';

export interface Diff {
  what: string;
  ref: string;
  class: DiffClass;
  expected?: unknown;
  found?: unknown;
  detail?: string;
  entityType?: 'work' | 'change';
  entityId?: string;
}

export interface ApplyContext {
  rec: Recorder;
  repo: string;
  workspaceId: string;
  projectId: string;
  githubId: string;
  // The Linear connection a work's linkback goes through, made when first needed.
  linearId: () => Promise<string>;
  // The agent a new work starts with: its project's Claude account.
  agentId: string | null;
  userByLogin: Map<string, string>;
  requestByNumber: Map<number, string>;
  // When the last pass read GitHub; null on the first one.
  lastPassAt: string | null;
}

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
const date = (s: string | null) => (s === null ? null : new Date(s));
const prNumberOf = (key: string) => Number(key.slice(key.lastIndexOf('#') + 1));

interface WorkFields {
  title: string;
  origin: WorkOrigin;
  request_id: string | null;
  state: WorkState;
  responsible_user_id: string | null;
  options: Record<string, unknown>;
  attempts: number;
  runner_id: string | null;
  closed_at: string | null;
}

export async function applyRepo(ctx: ApplyContext, mapped: MappedRepo): Promise<Diff[]> {
  const { rec, repo } = ctx;
  const trx = rec.trx;
  const diffs: Diff[] = [];
  const classOf = (touchedAt: string): DiffClass => (!ctx.lastPassAt || Date.parse(touchedAt) > Date.parse(ctx.lastPassAt) ? 'drift' : 'mismatch');

  // What the model has of this project, by its issue and PR on GitHub:
  // under whichever GitHub connection it was taken (#688). One taken under
  // another (the installation's, before the repo's workspace had its own)
  // moves to the repo's, the one its writes go with.
  const refs = await trx
    .selectFrom('external_refs')
    .innerJoin('connections', 'connections.id', 'external_refs.connection_id')
    .select([
      'external_refs.id',
      'external_refs.entity_type',
      'external_refs.entity_id',
      'external_refs.kind',
      'external_refs.external_id',
      'external_refs.connection_id',
    ])
    .where('connections.integration', '=', 'github')
    .where('external_refs.external_id', 'like', `${repo}#%`)
    .execute();
  const moved = refs.filter((r) => r.connection_id !== ctx.githubId);
  if (moved.length) {
    await trx
      .updateTable('external_refs')
      .set({ connection_id: ctx.githubId })
      .where(
        'id',
        'in',
        moved.map((r) => r.id),
      )
      .execute();
    // And their writes that haven't gone out yet, or failed for it: they go with that one too.
    // Their ref in the payload names the connection too.
    for (const r of moved)
      await trx
        .updateTable('outbox')
        .set({
          connection_id: ctx.githubId,
          payload: sql`case when payload->'ref'->>'connectionId' = ${r.connection_id} then jsonb_set(payload, '{ref,connectionId}', to_jsonb(${ctx.githubId}::text)) else payload end`,
        })
        .where('entity_type', '=', r.entity_type as 'work' | 'change')
        .where('entity_id', '=', r.entity_id)
        .where('connection_id', '=', r.connection_id)
        .where('state', 'in', ['pending', 'failed'])
        .execute();
  }
  const workByKey = new Map(refs.filter((r) => r.entity_type === 'work' && r.kind === 'work').map((r) => [r.external_id, r.entity_id]));
  const changeByKey = new Map(refs.filter((r) => r.entity_type === 'change' && r.kind === 'change').map((r) => [r.external_id, r.entity_id]));
  const prOfChange = new Map([...changeByKey].map(([key, id]) => [id, prNumberOf(key)]));

  const workIdByNumber = new Map<number, string>();
  // The works this pass brought: all of them comes from GitHub, as it was
  // before the model (an installation's first pass).
  const brought = new Set<string>();
  for (const work of mapped.works) {
    const want: WorkFields = {
      title: work.title,
      origin: work.origin,
      request_id: work.requestNumber !== null ? (ctx.requestByNumber.get(work.requestNumber) ?? null) : null,
      state: work.state,
      responsible_user_id: work.responsible ? (ctx.userByLogin.get(work.responsible) ?? null) : null,
      options: work.options,
      attempts: work.attempts,
      runner_id: work.runnerId,
      closed_at: iso(work.closedAt),
    };

    const existing = workByKey.get(work.key);
    const row = existing ? await trx.selectFrom('works').selectAll().where('id', '=', existing).executeTakeFirst() : undefined;

    if (!row) {
      const { id } = await trx
        .insertInto('works')
        .values({
          workspace_id: ctx.workspaceId,
          project_id: ctx.projectId,
          agent_connection_id: ctx.agentId,
          ...want,
          key: work.key,
          body: work.body,
          options: JSON.stringify(want.options),
          closed_at: date(want.closed_at),
          created_at: work.createdAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await trx
        .insertInto('external_refs')
        .values({ entity_type: 'work', entity_id: id, connection_id: ctx.githubId, kind: 'work', external_id: work.key, url: work.url })
        .execute();

      rec.count('works', 'created');
      rec.count('external_refs', 'created');

      await rec.event('work', id, 'work.imported', { ref: work.key, state: work.state, origin: work.origin }, ctx.githubId);

      diffs.push({
        what: 'work.missing',
        ref: work.key,
        class: classOf(work.touchedAt),
        expected: { state: work.state, origin: work.origin },
        entityType: 'work',
        entityId: id,
      });

      workIdByNumber.set(work.number, id);
      brought.add(id);
      continue;
    }

    workIdByNumber.set(work.number, row.id);
    // Its key and description follow the tracker, and aren't a difference
    // (#501, B1): a person edits a description all the time.
    if (row.key !== work.key || row.body !== work.body) {
      await trx.updateTable('works').set({ key: work.key, body: work.body }).where('id', '=', row.id).execute();
    }
    // What ronin decides of a work it already has is the model's (#501,
    // plan B, B2c): its state, its attempts and the runner that holds it.
    // The labels only reflect them, and one still in the outbox would undo
    // what the model decided, so the import neither copies nor compares
    // them: it brings what a person changes on GitHub.
    const have = { ...row, closed_at: iso(row.closed_at) };
    const set = { ...want, state: row.state, closed_at: have.closed_at, attempts: row.attempts, runner_id: row.runner_id };
    const diff = changedFields(set, have);
    if (!diff) {
      rec.count('works', 'unchanged');
      continue;
    }

    await trx
      .updateTable('works')
      .set({ ...set, options: JSON.stringify(set.options), closed_at: date(set.closed_at), updated_at: new Date().toISOString() })
      .where('id', '=', row.id)
      .execute();
    rec.count('works', 'updated');

    const found = Object.fromEntries(Object.keys(diff.expected).map((k) => [k, diff.found[k]]));
    await rec.event('work', row.id, 'work.updated', { ref: work.key, fields: Object.keys(diff.expected) }, ctx.githubId);
    diffs.push({ what: 'work.fields', ref: work.key, class: classOf(work.touchedAt), expected: diff.expected, found, entityType: 'work', entityId: row.id });
  }

  const changeIdByNumber = new Map<number, string>();
  for (const change of mapped.changes) {
    const want = {
      work_id: change.workNumber !== null ? (workIdByNumber.get(change.workNumber) ?? null) : null,
      branch: change.branch,
      state: change.state,
      head_sha: change.headSha,
      auto_merge: change.autoMerge,
      draft: change.draft,
      attempts: change.attempts,
    };

    const existing = changeByKey.get(change.key);
    const row = existing
      ? await trx
          .selectFrom('changes')
          .select(['id', 'work_id', 'branch', 'state', 'head_sha', 'auto_merge', 'draft', 'attempts'])
          .where('id', '=', existing)
          .executeTakeFirst()
      : undefined;

    if (!row) {
      const { id } = await trx
        .insertInto('changes')
        .values({ project_id: ctx.projectId, ...want, created_at: change.createdAt })
        .returning('id')
        .executeTakeFirstOrThrow();

      await trx
        .insertInto('external_refs')
        .values({ entity_type: 'change', entity_id: id, connection_id: ctx.githubId, kind: 'change', external_id: change.key, url: change.url })
        .execute();

      rec.count('changes', 'created');
      rec.count('external_refs', 'created');

      await rec.event('change', id, 'change.imported', { ref: change.key, state: change.state }, ctx.githubId);

      diffs.push({
        what: 'change.missing',
        ref: change.key,
        class: classOf(change.touchedAt),
        expected: { state: change.state },
        entityType: 'change',
        entityId: id,
      });

      changeIdByNumber.set(change.number, id);
      prOfChange.set(id, change.number);
      continue;
    }

    changeIdByNumber.set(change.number, row.id);
    // Its attempts are the model's, as a work's (B2c).
    const set = { ...want, attempts: row.attempts };
    const diff = changedFields(set, row);
    if (!diff) {
      rec.count('changes', 'unchanged');
      continue;
    }

    await trx
      .updateTable('changes')
      .set({ ...set, updated_at: new Date().toISOString() })
      .where('id', '=', row.id)
      .execute();

    rec.count('changes', 'updated');

    await rec.event(
      'change',
      row.id,
      diff.expected.state !== undefined ? 'change.state_changed' : 'change.updated',
      { ref: change.key, fields: Object.keys(diff.expected) },
      ctx.githubId,
    );

    diffs.push({
      what: 'change.fields',
      ref: change.key,
      class: classOf(change.touchedAt),
      expected: diff.expected,
      found: diff.found,
      entityType: 'change',
      entityId: row.id,
    });
  }

  for (const work of mapped.works) {
    const workId = workIdByNumber.get(work.number)!;
    const cls = classOf(work.touchedAt);

    // Its tasks, by position: the checklist's order. Only for a work this
    // pass brought: the model's own are the model's (B3), and the checklist
    // is their reflection.
    const have = await trx
      .selectFrom('tasks')
      .select(['id', 'position', 'title', 'state', 'change_id'])
      .where('work_id', '=', workId)
      .orderBy('position')
      .execute();

    const view = (t: { position: number; title: string; state: string; pr: number | null }) => t;
    const foundTasks = have.map((t) =>
      view({ position: t.position, title: t.title, state: t.state, pr: t.change_id ? (prOfChange.get(t.change_id) ?? null) : null }),
    );
    const wantTasks = work.tasks.map((t) =>
      view({ position: t.position, title: t.title, state: t.state, pr: t.prNumber !== null && changeIdByNumber.has(t.prNumber) ? t.prNumber : null }),
    );

    if (brought.has(workId) && !same(foundTasks, wantTasks)) {
      for (const t of work.tasks) {
        const values = { title: t.title, state: t.state, change_id: t.prNumber !== null ? (changeIdByNumber.get(t.prNumber) ?? null) : null };
        const current = have.find((h) => h.position === t.position);
        if (!current) {
          const { id } = await trx
            .insertInto('tasks')
            .values({ work_id: workId, position: t.position, ...values })
            .returning('id')
            .executeTakeFirstOrThrow();

          rec.count('tasks', 'created');
          await rec.event('task', id, 'task.imported', { ref: work.key, position: t.position, state: t.state });
        } else if (!same(values, { title: current.title, state: current.state, change_id: current.change_id })) {
          await trx
            .updateTable('tasks')
            .set({ ...values, updated_at: new Date().toISOString() })
            .where('id', '=', current.id)
            .execute();

          rec.count('tasks', 'updated');

          await rec.event('task', current.id, current.state !== t.state ? 'task.state_changed' : 'task.updated', {
            ref: work.key,
            position: t.position,
            from: current.state,
            to: t.state,
          });
        } else rec.count('tasks', 'unchanged');
      }

      for (const extra of have.filter((h) => !work.tasks.some((t) => t.position === h.position))) {
        await trx.deleteFrom('tasks').where('id', '=', extra.id).execute();
        rec.count('tasks', 'removed');
        await rec.event('task', extra.id, 'task.removed', { ref: work.key, position: extra.position });
      }
    } else rec.count('tasks', 'unchanged', have.length);

    await syncBlocks(ctx, 'work', workId, work.key, work.blocks, cls, diffs, brought.has(workId));

    // Its Linear issue, once per connection (the database refuses a second).
    if (work.linear) {
      const linearId = await ctx.linearId();
      const ref = await trx
        .selectFrom('external_refs')
        .select(['id', 'entity_type', 'entity_id', 'url'])
        .where('connection_id', '=', linearId)
        .where('kind', '=', 'work')
        .where('external_id', '=', work.linear.id)
        .executeTakeFirst();

      if (!ref) {
        // A work has one Linear issue: a moved linkback replaces it.
        const old = await trx
          .deleteFrom('external_refs')
          .where('entity_type', '=', 'work')
          .where('entity_id', '=', workId)
          .where('connection_id', '=', linearId)
          .returning('external_id')
          .executeTakeFirst();

        await trx
          .insertInto('external_refs')
          .values({ entity_type: 'work', entity_id: workId, connection_id: linearId, kind: 'work', external_id: work.linear.id, url: work.linear.url || null })
          .execute();

        rec.count('external_refs', old ? 'updated' : 'created');
        await rec.event('work', workId, 'work.ref_linked', { ref: work.key, linear: work.linear.id, ...(old ? { replaces: old.external_id } : {}) }, linearId);

        diffs.push({
          what: 'work.linear',
          ref: work.key,
          class: cls,
          expected: work.linear.id,
          found: old?.external_id ?? null,
          entityType: 'work',
          entityId: workId,
        });
      } else if (ref.entity_type !== 'work' || ref.entity_id !== workId) {
        diffs.push({
          what: 'linear.taken',
          ref: work.key,
          class: 'mismatch',
          detail: `${work.linear.id} ya es de otro ${ref.entity_type} (${ref.entity_id})`,
          entityType: 'work',
          entityId: workId,
        });
      } else if (work.linear.url && ref.url !== work.linear.url) {
        await trx.updateTable('external_refs').set({ url: work.linear.url }).where('id', '=', ref.id).execute();
        rec.count('external_refs', 'updated');
        await rec.event('work', workId, 'work.ref_updated', { ref: work.key, linear: work.linear.id }, linearId);
      } else rec.count('external_refs', 'unchanged');
    }
  }

  for (const change of mapped.changes) {
    await syncBlocks(ctx, 'change', changeIdByNumber.get(change.number)!, change.key, change.blocks, classOf(change.touchedAt), diffs);
  }

  for (const a of mapped.anomalies) {
    const key = `${repo}#${a.number}`;
    const workId = workByKey.get(key) ?? workIdByNumber.get(a.number);
    const changeId = changeIdByNumber.get(a.number);

    diffs.push({
      what: a.what,
      ref: key,
      class: 'mismatch',
      detail: a.detail,
      ...(workId ? { entityType: 'work' as const, entityId: workId } : changeId ? { entityType: 'change' as const, entityId: changeId } : {}),
    });
  }

  return diffs;
}

// The import's events about blocks: the same as Recorder.event writes.
const IMPORT_EVENTS = { source: 'import' };

// The open blocks the import manages (ronin:blocked, no responsible): opened,
// brought up to date or resolved to say what GitHub says. A block of another
// reason (one the core opens) is left alone, and so is the ronin:blocked of
// a work the model already had, which is the model's and only its
// reflection (B2c): only a work the pass just brought takes it from GitHub.
async function syncBlocks(
  ctx: ApplyContext,
  entityType: 'work' | 'change',
  entityId: string,
  key: string,
  want: MappedBlock[],
  cls: DiffClass,
  diffs: Diff[],
  brought = false,
): Promise<void> {
  const { rec } = ctx;
  const writes = (reason: string) => brought || entityType !== 'work' || reason !== BLOCK_LABELED;
  want = want.filter((b) => writes(b.reason));
  const managed = await rec.trx
    .selectFrom('blocks')
    .select(['id', 'reason', 'detail', 'unblock'])
    .where('entity_type', '=', entityType)
    .where('entity_id', '=', entityId)
    .where('resolved_at', 'is', null)
    .where('reason', 'in', IMPORT_BLOCK_REASONS)
    .execute();
  const open = managed.filter((b) => writes(b.reason));

  const view = (b: { reason: string; detail: string | null }) => ({ reason: b.reason, detail: b.detail });
  const sort = (list: Array<{ reason: string; detail: string | null }>) => [...list].map(view).sort((a, b) => a.reason.localeCompare(b.reason));

  if (canonical(sort(open)) !== canonical(sort(want))) {
    diffs.push({ what: `${entityType}.blocks`, ref: key, class: cls, expected: sort(want), found: sort(open), entityType, entityId });
  }

  const on = { type: entityType, id: entityId };
  for (const b of want) {
    const current = open.find((o) => o.reason === b.reason);
    if (current && current.detail === b.detail && same(current.unblock, b.unblock)) {
      rec.count('blocks', 'unchanged');
      continue;
    }

    await openBlock(rec.trx, IMPORT_EVENTS, { on, reason: b.reason, detail: b.detail, unblock: b.unblock, payload: { ref: key } });
    rec.count('blocks', current ? 'updated' : 'created');
    rec.count('events', 'created');
  }

  for (const gone of open.filter((o) => !want.some((b) => b.reason === o.reason))) {
    await resolveBlock(rec.trx, IMPORT_EVENTS, on, gone.reason, { payload: { ref: key } });
    rec.count('blocks', 'updated');
    rec.count('events', 'created');
  }
}
