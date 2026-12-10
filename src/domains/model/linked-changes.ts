import type { Db } from '@platform/db/db.js';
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
// it. When it merges, the issue goes one status forward in its workflow
// (issues.advance); closed without merging, it only stays closed.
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
}

const source = 'dashboard';

export async function linkPr(db: Db, repo: string, target: ExternalRef, pr: LinkedPr, login: string): Promise<void> {
  const work = await lookupWork(db, repo, target);
  if (!work?.projectId) throw new LinkError('El issue no está en el modelo de ronin.');

  await db.transaction().execute(async (trx) => {
    const linked = await trx.selectFrom('changes').select('id').where('work_id', '=', work.id).where('state', 'in', ['open', 'merged']).executeTakeFirst();
    if (linked) throw new LinkError('Este issue ya tiene un pull request.');

    const ctx = { source, connectionId: work.connectionId, onBehalfOf: await userOf(trx, login) };
    const existing = await trx
      .selectFrom('external_refs')
      .innerJoin('changes', 'changes.id', 'external_refs.entity_id')
      .select(['changes.id', 'changes.work_id'])
      .where('external_refs.entity_type', '=', 'change')
      .where('external_refs.kind', '=', 'change')
      .where('external_refs.external_id', '=', refKey(repo, pr.number))
      .executeTakeFirst();
    if (existing?.work_id) throw new LinkError(`#${pr.number} ya es el pull request de otro issue.`);

    const now = new Date().toISOString();
    const changeId = existing
      ? existing.id
      : (
          await trx
            .insertInto('changes')
            .values({ project_id: work.projectId!, work_id: work.id, branch: pr.branch, state: 'open', draft: pr.draft, head_sha: pr.headSha ?? null })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
    if (existing) await moveChange(trx, ctx, changeId, 'open');
    else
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
    await trx.updateTable('changes').set({ work_id: work.id, linked_by: login, updated_at: now }).where('id', '=', changeId).execute();
    await recordEvent(trx, ctx, { entity: { type: 'change', id: changeId }, kind: 'change.linked', payload: { work: work.id, pr: pr.number, by: login } });
    await enqueueLinkChange(trx, work, { number: pr.number, url: pr.url }, pr.title);
  });
}

// Its pull request out of the issue, and its link out of the tracker. Only
// one linked by hand: ronin's own stay.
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
  });
}

// The open pull requests linked by hand in the repo, for the tick to follow.
export async function openLinkedPrs(db: Db, repo: string): Promise<Array<{ changeId: string; workId: string; pr: number }>> {
  const rows = await db
    .selectFrom('changes')
    .innerJoin('projects', 'projects.id', 'changes.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.id', 'changes.work_id', 'external_refs.external_id'])
    .where('projects.repo', '=', repo)
    .where('changes.state', '=', 'open')
    .where('changes.linked_by', 'is not', null)
    .where('changes.work_id', 'is not', null)
    .execute();

  return rows.map((r) => ({ changeId: r.id, workId: r.work_id!, pr: Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)) }));
}

// A linked pull request merged or closed without merging. Merged, its issue
// goes one status forward. Returns the work's id when there's something for
// the tracker.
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
    if (!merged || !work) return null;

    const ref: WorkRef = { id: work.id, projectId: work.project_id, connectionId: work.connection_id, externalId: work.external_id };
    await enqueueWrite(trx, {
      connectionId: ref.connectionId,
      operation: 'issues.advance',
      payload: { ref: refOf(ref), pr: refKey(repo, linked.pr) },
      key: `advance:${work.id}:${linked.pr}`,
      onBehalfOf: null,
      concerns: { type: 'work', id: work.id },
    });

    return work.id;
  });
}

const refOf = (work: WorkRef): ExternalRef => ({ connectionId: work.connectionId, kind: 'work', id: work.externalId });

async function linkedOf(trx: Parameters<typeof codeConnection>[0], work: WorkRef, repo: string, prNumber: number) {
  return trx
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.id', 'external_refs.url'])
    .where('changes.work_id', '=', work.id)
    .where('changes.linked_by', 'is not', null)
    .where('external_refs.external_id', '=', refKey(repo, prNumber))
    .executeTakeFirst();
}
