import type { Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { BLOCK_WRITE_EXPIRED, BLOCK_WRITE_FAILED, unblockWrites, type UnblockAction } from '@domains/outbox/outbox.js';
import type { Querier } from '@domains/work/events.js';
import type { BlockedThing } from '@domains/work/blocks.js';
import { refKey } from './keys.js';

// The writes about an issue or a PR that didn't go out (#501, §7): a
// write_failed or write_expired block on its work or change, with the
// outbox rows it holds. Until a person decides, they and the ones about
// the same thing that came after wait. The dashboard shows them and
// offers to send them again or discard them (§8 step 3).
//
// What an item covers (`StuckScope`): its GitHub issues and PRs by number,
// and a work of another tracker (Linear) by its ref there. A PR's number
// also covers the work its change belongs to, wherever its issue lives: a
// Linear work's block shows on its PR's page too.

const REASONS = [BLOCK_WRITE_FAILED, BLOCK_WRITE_EXPIRED] as const;

// What each operation is, in the words of the page.
const WHAT: Record<string, string> = {
  'issues.reflectState': 'el estado del issue (sus labels)',
  'issues.comment': 'un comentario en el issue',
  'issues.assign': 'el asignado del issue',
  'issues.reflectTasks': 'las tareas del issue',
  'issues.linkChange': 'el enlace del pull request en el issue',
  'code.openChange': 'abrir el pull request',
  'code.updateChange': 'poner al día el pull request',
  'code.comment': 'un comentario en el pull request',
  'code.setStatus': 'un estado del pull request',
  'notify.send': 'un aviso',
};

export interface StuckWrite {
  operation: string;
  what: string;
  error: string | null;
}

export interface StuckWrites {
  // The issue's work or the PR's change, by its number; a work of another
  // tracker, by its key there (ENG-12).
  number?: number;
  key?: string;
  // Failed, or a day without going out.
  expired: boolean;
  writes: StuckWrite[];
}

export interface StuckScope {
  numbers: number[];
  // Works of another tracker, by their ref there.
  works?: ExternalRef[];
}

// The stuck writes about what the scope covers in the repo.
export async function stuckWritesOf(db: Db, repo: string, scope: StuckScope): Promise<StuckWrites[]> {
  const blocks = await openWriteBlocks(db, repo, scope);
  const ids = blocks.flatMap((b) => b.outbox);
  const rows = ids.length
    ? await db.selectFrom('outbox').select(['id', 'operation', 'last_error']).where('id', 'in', ids).where('state', '=', 'failed').execute()
    : [];

  return blocks
    .map((b) => ({
      ...(b.number !== undefined ? { number: b.number } : {}),
      ...(b.key ? { key: b.key } : {}),
      expired: b.reason === BLOCK_WRITE_EXPIRED,
      writes: rows.filter((r) => b.outbox.includes(r.id)).map((r) => ({ operation: r.operation, what: WHAT[r.operation] ?? r.operation, error: r.last_error })),
    }))
    .filter((s) => s.writes.length > 0);
}

// A person sends them again or discards them, as `login`: every stuck
// write the scope covers. Returns how many rows it handled.
export async function unblockStuckWrites(db: Db, repo: string, scope: StuckScope, action: UnblockAction, login: string): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const by = await trx
      .selectFrom('identity_accounts')
      .select('user_id')
      .where('integration', '=', 'github')
      .where((eb) => eb(eb.fn('lower', ['login']), '=', login.toLowerCase()))
      .executeTakeFirst();
    let handled = 0;
    for (const block of await openWriteBlocks(trx, repo, scope)) {
      const rows = await unblockWrites(trx, block.on, block.reason, action, { by: by?.user_id ?? null });
      handled += rows?.length ?? 0;
    }

    return handled;
  });
}

type WriteBlock = {
  on: BlockedThing;
  reason: (typeof REASONS)[number];
  number?: number;
  key?: string;
  outbox: string[];
};

async function openWriteBlocks(db: Querier, repo: string, scope: StuckScope): Promise<WriteBlock[]> {
  const keys = scope.numbers.map((n) => refKey(repo, n));
  const works = scope.works ?? [];
  if (keys.length === 0 && works.length === 0) return [];

  const open = () =>
    db
      .selectFrom('blocks')
      .select(['blocks.entity_type', 'blocks.entity_id', 'blocks.reason', 'blocks.unblock'])
      .where('blocks.reason', 'in', REASONS)
      .where('blocks.resolved_at', 'is', null);
  const found: WriteBlock[] = [];
  const add = (r: { entity_type: string; entity_id: string; reason: string; unblock: unknown }, id: { number?: number; key?: string }) => {
    if (found.some((b) => b.on.type === r.entity_type && b.on.id === r.entity_id)) return;
    const unblock = (r.unblock ?? {}) as { outbox?: Array<{ id: string }> };
    found.push({
      on: { type: r.entity_type as BlockedThing['type'], id: String(r.entity_id) },
      reason: r.reason as WriteBlock['reason'],
      ...id,
      outbox: (unblock.outbox ?? []).map((o) => String(o.id)),
    });
  };

  // The GitHub issues and PRs, by their number.
  if (keys.length) {
    const rows = await open()
      .innerJoin('external_refs', (join) =>
        join.onRef('external_refs.entity_id', '=', 'blocks.entity_id').onRef('external_refs.entity_type', '=', 'blocks.entity_type'),
      )
      .select('external_refs.external_id')
      .where('external_refs.kind', 'in', ['work', 'change'])
      .where('external_refs.external_id', 'in', keys)
      .execute();
    for (const r of rows) add(r, { number: Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)) });
  }

  // The works of another tracker: the item's own, and the ones the PRs' changes belong to.
  const ofTracker = works.length
    ? await db
        .selectFrom('external_refs')
        .select('entity_id')
        .where('entity_type', '=', 'work')
        .where('kind', '=', 'work')
        .where((eb) => eb.or(works.map((w) => eb.and([eb('connection_id', '=', w.connectionId), eb('external_id', '=', w.id)]))))
        .execute()
    : [];
  const ofChanges = keys.length
    ? await db
        .selectFrom('external_refs')
        .innerJoin('changes', 'changes.id', 'external_refs.entity_id')
        .select('changes.work_id as entity_id')
        .where('external_refs.entity_type', '=', 'change')
        .where('external_refs.kind', '=', 'change')
        .where('external_refs.external_id', 'in', keys)
        .where('changes.work_id', 'is not', null)
        .execute()
    : [];
  const workIds = [...new Set([...ofTracker, ...ofChanges].map((r) => String(r.entity_id)))];
  if (workIds.length) {
    const rows = await open()
      .innerJoin('works', 'works.id', 'blocks.entity_id')
      .select('works.key')
      .where('blocks.entity_type', '=', 'work')
      .where('blocks.entity_id', 'in', workIds)
      .execute();
    for (const r of rows) add(r, r.key ? { key: r.key } : {});
  }

  return found;
}
