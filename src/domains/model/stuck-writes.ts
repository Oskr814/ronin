import type { Db } from '@platform/db/db.js';
import { BLOCK_WRITE_EXPIRED, BLOCK_WRITE_FAILED, unblockWrites, type UnblockAction } from '@domains/outbox/outbox.js';
import type { Querier } from '@domains/work/events.js';
import { refKey } from './keys.js';

// The writes about an issue or a PR that didn't go out (#501, §7): a
// write_failed or write_expired block on its work or change, with the
// outbox rows it holds. Until a person decides, they and the ones about
// the same thing that came after wait. The dashboard shows them and
// offers to send them again or discard them (§8 step 3).

const REASONS = [BLOCK_WRITE_FAILED, BLOCK_WRITE_EXPIRED] as const;

// What each operation is, in the words of the page.
const WHAT: Record<string, string> = {
  'issues.reflectState': 'el estado del issue (sus labels)',
  'issues.comment': 'un comentario en el issue',
  'issues.assign': 'el asignado del issue',
  'issues.reflectTasks': 'las tareas del issue',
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
  // The issue's work or the PR's change, by its number.
  number: number;
  // Failed, or a day without going out.
  expired: boolean;
  writes: StuckWrite[];
}

// The stuck writes about these issues and PRs of the repo.
export async function stuckWritesOf(db: Db, repo: string, numbers: number[]): Promise<StuckWrites[]> {
  const blocks = await openWriteBlocks(db, repo, numbers);
  const ids = blocks.flatMap((b) => b.outbox);
  const rows = ids.length
    ? await db.selectFrom('outbox').select(['id', 'operation', 'last_error']).where('id', 'in', ids).where('state', '=', 'failed').execute()
    : [];

  return blocks
    .map((b) => ({
      number: b.number,
      expired: b.reason === BLOCK_WRITE_EXPIRED,
      writes: rows.filter((r) => b.outbox.includes(r.id)).map((r) => ({ operation: r.operation, what: WHAT[r.operation] ?? r.operation, error: r.last_error })),
    }))
    .filter((s) => s.writes.length > 0);
}

// A person sends them again or discards them, as `login`: every stuck
// write about these issues and PRs. Returns how many rows it handled.
export async function unblockStuckWrites(db: Db, repo: string, numbers: number[], action: UnblockAction, login: string): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const by = await trx
      .selectFrom('identity_accounts')
      .select('user_id')
      .where('integration', '=', 'github')
      .where((eb) => eb(eb.fn('lower', ['login']), '=', login.toLowerCase()))
      .executeTakeFirst();
    let handled = 0;
    for (const block of await openWriteBlocks(trx, repo, numbers)) {
      const rows = await unblockWrites(trx, block.on, block.reason, action, { by: by?.user_id ?? null });
      handled += rows?.length ?? 0;
    }

    return handled;
  });
}

async function openWriteBlocks(db: Querier, repo: string, numbers: number[]) {
  if (numbers.length === 0) return [];

  const keys = numbers.map((n) => refKey(repo, n));
  const rows = await db
    .selectFrom('blocks')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'blocks.entity_id').onRef('external_refs.entity_type', '=', 'blocks.entity_type'),
    )
    .select(['blocks.entity_type', 'blocks.entity_id', 'blocks.reason', 'blocks.unblock', 'external_refs.external_id'])
    .where('blocks.reason', 'in', REASONS)
    .where('blocks.resolved_at', 'is', null)
    .where('external_refs.kind', 'in', ['work', 'change'])
    .where('external_refs.external_id', 'in', keys)
    .execute();

  return rows.map((r) => ({
    on: { type: r.entity_type, id: r.entity_id },
    reason: r.reason as (typeof REASONS)[number],
    number: Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)),
    outbox: ((r.unblock.outbox ?? []) as Array<{ id: string }>).map((o) => String(o.id)),
  }));
}
