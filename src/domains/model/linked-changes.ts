import type { Db } from '@platform/db/db.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { recordEvent } from '@domains/model/work/events.js';
import { moveChange } from '@domains/model/work/work.js';
import { enqueueWrite } from './outbox/outbox.js';
import { refKey } from './keys.js';
import { codeConnection, lookupWork, userOf } from './writes-rows.js';
import { enqueueLinkChange } from './writes-tracker.js';
import type { WorkRef } from './types.js';

// A pull request that already existed, linked by hand to an issue of
// another tracker (#945): the work's change, with who linked it, so the
// issue's page shows it and the tracker gets its link. ronin doesn't work on
// it. An issue may have several (#956): when the last one still open merges,
// the issue goes one status forward in its workflow (issues.advance); closed
// without merging, it only stays closed. Replaced, the one before is closed
// and stays on the issue as replaced by the new one.
// None of this reflects the work's state: it may not be delegated, and its
// issue stays where the person left it.

export class LinkError extends Error {}

export interface LinkedPr {
  number: number;
  url: string;
  title: string;
  branch: string;
  draft: boolean;
  headSha?: string | null;
  author?: string | null;
  // How it stands: open, unless an import brings one that ended (#1292).
  state?: 'open' | 'merged' | 'closed';
}

const source = 'dashboard';

export async function linkPr(db: Db, repo: string, target: ExternalRef, pr: LinkedPr, login: string): Promise<void> {
  const work = await lookupWork(db, repo, target);
  if (!work?.projectId) throw new LinkError('El issue no está en el modelo de ronin.');

  await db.transaction().execute(async (trx) => {
    const ctx = { source, connectionId: work.connectionId, onBehalfOf: await userOf(trx, login) };
    await attach(trx, ctx, work, repo, pr, login);
  });
}

// One of its pull requests replaced by another (#956): the new one linked
// as Vincular does, the one before closed (GitHub's is closed by whoever
// asked, before this) and kept on the issue, replaced. The issue's status
// in the tracker doesn't move: there's still one open.
export async function replacePr(db: Db, repo: string, target: ExternalRef, old: number, pr: LinkedPr, login: string): Promise<void> {
  const work = await lookupWork(db, repo, target);
  if (!work?.projectId) throw new LinkError('El issue no está en el modelo de ronin.');

  await db.transaction().execute(async (trx) => {
    // Already closed is fine: GitHub's webhook may have got here first.
    const row = await linkedOf(trx, work, repo, old);
    if (!row || row.state === 'merged') throw new LinkError(`#${old} no es un pull request abierto de este issue.`);

    const ctx = { source, connectionId: work.connectionId, onBehalfOf: await userOf(trx, login) };
    await attach(trx, ctx, work, repo, pr, login);
    await moveChange(trx, ctx, row.id, 'closed');
    await recordEvent(trx, ctx, {
      entity: { type: 'change', id: row.id },
      kind: 'change.replaced',
      payload: { work: work.id, pr: old, replacement: pr.number, by: login },
    });
  });
}

// The pull request as the work's change, with who linked it, and its link
// on its way to the tracker. Any number of them, as long as ronin isn't
// working the issue in its own.
async function attach(trx: Querier, ctx: EventContext, work: WorkRef & { projectId: string | null }, repo: string, pr: LinkedPr, login: string): Promise<void> {
  const own = await trx
    .selectFrom('changes')
    .select('id')
    .where('work_id', '=', work.id)
    .where('state', 'in', ['open', 'merged'])
    .where('linked_by', 'is', null)
    .executeTakeFirst();
  if (own) throw new LinkError('Este issue ya tiene el pull request de ronin.');

  const existing = await trx
    .selectFrom('external_refs')
    .innerJoin('changes', 'changes.id', 'external_refs.entity_id')
    .select(['changes.id', 'changes.work_id', 'changes.state'])
    .where('external_refs.entity_type', '=', 'change')
    .where('external_refs.kind', '=', 'change')
    .where('external_refs.external_id', '=', refKey(repo, pr.number))
    .executeTakeFirst();
  if (existing?.work_id === work.id && existing.state !== 'closed') throw new LinkError(`#${pr.number} ya está vinculado a este issue.`);
  if (existing?.work_id && existing.work_id !== work.id) throw new LinkError(`#${pr.number} ya es el pull request de otro issue.`);

  const now = new Date().toISOString();
  const state = pr.state ?? 'open';
  const changeId = existing
    ? existing.id
    : (
        await trx
          .insertInto('changes')
          .values({ project_id: work.projectId!, work_id: work.id, branch: pr.branch, state, draft: pr.draft, head_sha: pr.headSha ?? null })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
  if (existing) {
    // Closed, it only merges open.
    if (existing.state === 'closed' && state === 'merged') await moveChange(trx, ctx, changeId, 'open');
    await moveChange(trx, ctx, changeId, state);
  } else
    await trx
      .insertInto('external_refs')
      .values({
        entity_type: 'change',
        entity_id: changeId,
        connection_id: await codeConnection(trx, work),
        kind: 'change',
        external_id: refKey(repo, pr.number),
        url: pr.url,
      })
      .execute();
  await trx
    .updateTable('changes')
    .set({ work_id: work.id, linked_by: login, title: pr.title, ...(pr.author ? { author: pr.author } : {}), updated_at: now })
    .where('id', '=', changeId)
    .execute();
  await recordEvent(trx, ctx, { entity: { type: 'change', id: changeId }, kind: 'change.linked', payload: { work: work.id, pr: pr.number, by: login } });
  // One that ended is history: the tracker isn't written to for it.
  if (state === 'open') await enqueueLinkChange(trx, work, { number: pr.number, url: pr.url }, pr.title);
}

// Its pull request out of the issue, and its link out of the tracker. Only
// one linked by hand: ronin's own stay. The last one open out, with one
// merged, the issue goes forward as if that one had merged last.
export async function unlinkPr(db: Db, repo: string, target: ExternalRef, prNumber: number, login: string): Promise<void> {
  const work = await lookupWork(db, repo, target);
  if (!work) throw new LinkError('El issue no está en el modelo de ronin.');

  await db.transaction().execute(async (trx) => {
    const row = await linkedOf(trx, work, repo, prNumber);
    if (!row) throw new LinkError(`#${prNumber} no está vinculado a este issue.`);

    const ctx = { source, connectionId: work.connectionId, onBehalfOf: await userOf(trx, login) };
    await trx.updateTable('changes').set({ work_id: null, linked_by: null, updated_at: new Date().toISOString() }).where('id', '=', row.id).execute();
    await recordEvent(trx, ctx, { entity: { type: 'change', id: row.id }, kind: 'change.unlinked', payload: { work: work.id, pr: prNumber, by: login } });
    if (row.url)
      await enqueueWrite(trx, {
        connectionId: work.connectionId,
        operation: 'issues.unlinkChange',
        payload: { ref: refOf(work), url: row.url },
        key: `unlink:${work.id}:${prNumber}:${Date.now()}`,
        onBehalfOf: null,
        concerns: { type: 'work', id: work.id },
      });
    await advanceIfLast(trx, work, repo);
  });
}

// The open pull requests linked by hand in the repo, for the tick to follow.
export async function openLinkedPrs(db: Db, repo: string): Promise<Array<{ changeId: string; workId: string; pr: number; headSha: string | null }>> {
  const rows = await db
    .selectFrom('changes')
    .innerJoin('projects', 'projects.id', 'changes.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.id', 'changes.work_id', 'changes.head_sha', 'external_refs.external_id'])
    .where('projects.repo', '=', repo)
    .where('changes.state', '=', 'open')
    .where('changes.linked_by', 'is not', null)
    .where('changes.work_id', 'is not', null)
    .execute();

  return rows.map((r) => ({
    changeId: r.id,
    workId: r.work_id!,
    pr: Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)),
    headSha: r.head_sha,
  }));
}

// A linked pull request got commits outside ronin (#955): its head, as the
// tick read it. False when it was already that one.
export async function linkedPrMoved(db: Db, changeId: string, headSha: string): Promise<boolean> {
  const moved = await db
    .updateTable('changes')
    .set({ head_sha: headSha, updated_at: new Date().toISOString() })
    .where('id', '=', changeId)
    .where((eb) => eb.or([eb('head_sha', 'is', null), eb('head_sha', '!=', headSha)]))
    .executeTakeFirst();

  return Number(moved.numUpdatedRows) > 0;
}

// Its title and author, as the tick read them (#1293).
export async function linkedPrShown(db: Db, changeId: string, shown: { title?: string; author?: string | null }): Promise<void> {
  if (!shown.title) return;

  await db
    .updateTable('changes')
    .set({ title: shown.title, ...(shown.author ? { author: shown.author } : {}) })
    .where('id', '=', changeId)
    .execute();
}

// A linked pull request merged or closed without merging. The last one
// open of its issue, with one of them merged, the issue goes one status
// forward. Returns the work's id when there's something for the tracker.
export async function linkedPrEnded(db: Db, repo: string, linked: { changeId: string; workId: string; pr: number }, merged: boolean): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const work = await trx
      .selectFrom('external_refs')
      .innerJoin('works', 'works.id', 'external_refs.entity_id')
      .select(['works.id', 'works.project_id', 'external_refs.connection_id', 'external_refs.external_id'])
      .where('external_refs.entity_type', '=', 'work')
      .where('external_refs.kind', '=', 'work')
      .where('works.id', '=', linked.workId)
      .executeTakeFirst();
    const ctx = { source: 'tick', connectionId: work?.connection_id ?? null };
    await moveChange(trx, ctx, linked.changeId, merged ? 'merged' : 'closed');
    if (!work) return null;

    const ref: WorkRef = { id: work.id, projectId: work.project_id, connectionId: work.connection_id, externalId: work.external_id };

    return (await advanceIfLast(trx, ref, repo)) ? work.id : null;
  });
}

// The issue one status forward once none of its linked pull requests is
// still open and one of them merged: the last one merged names the write,
// so the same merge never moves it twice. Whether it was asked now.
async function advanceIfLast(trx: Querier, work: WorkRef, repo: string): Promise<boolean> {
  const linked = await trx
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.state', 'external_refs.external_id'])
    .where('changes.work_id', '=', work.id)
    .where('changes.linked_by', 'is not', null)
    .where('changes.state', 'in', ['open', 'merged'])
    .orderBy('changes.updated_at', 'desc')
    .execute();
  const last = linked.find((c) => c.state === 'merged');
  if (!last || linked.some((c) => c.state === 'open')) return false;

  const pr = last.external_id.slice(last.external_id.lastIndexOf('#') + 1);
  const { created } = await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.advance',
    payload: { ref: refOf(work), pr: refKey(repo, Number(pr)) },
    key: `advance:${work.id}:${pr}`,
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });

  return created;
}

const refOf = (work: WorkRef): ExternalRef => ({ connectionId: work.connectionId, kind: 'work', id: work.externalId });

async function linkedOf(trx: Querier, work: WorkRef, repo: string, prNumber: number) {
  return trx
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.id', 'changes.state', 'external_refs.url'])
    .where('changes.work_id', '=', work.id)
    .where('changes.linked_by', 'is not', null)
    .where('external_refs.external_id', '=', refKey(repo, prNumber))
    .executeTakeFirst();
}
