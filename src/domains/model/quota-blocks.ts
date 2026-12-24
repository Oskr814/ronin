import { sql } from 'kysely';
import type { AgentQuotaError } from '@platform/agents/errors.js';
import { UNKNOWN_LIMIT_RETRY_MS } from '@platform/claude/claude-usage.js';
import { openBlock, openBlocksOf, resolveBlock, resolveDueBlocks } from '@domains/model/work/blocks.js';
import type { BlockedThing, EventContext, Querier } from '@domains/model/work/types.js';
import { agentName } from '@platform/agents/agent-names.js';
import { BLOCK_QUOTA } from './keys.js';

// A work whose agent ran out of quota (#501, S3, #508) is blocked in the
// model: `quota_exhausted`, with the account in `detail` and its reset in
// `unblock.resolveAt`. Today it only records what the tick does, which
// waits as always and never blocks on GitHub: the block resolves itself
// when the quota comes back (settleQuotaBlocks). When works are assigned
// to an agent from ronin (S4), it's what its responsible decides on:
// wait, or hand the work to another agent.

export interface QuotaWait {
  // The account's name and its key in the quota registry (claude:<name>).
  account: string;
  resource: string;
  error: AgentQuotaError;
  // The change whose run waited or was cut, when there is one.
  change?: string;
}

// Opens the block, or moves its reset forward. A wait for the same reset
// writes nothing: the tick asks again on every pass.
export async function blockOnQuota(trx: Querier, ctx: EventContext, on: BlockedThing, wait: QuotaWait): Promise<boolean> {
  const at = ctx.at ?? new Date();
  const { error } = wait;
  const resolveAt = error.resetAt ?? new Date(at.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString();
  const estimated = error.estimated === true || !error.resetAt;

  const open = (await openBlocksOf(trx, on)).find((b) => b.reason === BLOCK_QUOTA);
  if (open && open.unblock.resolveAt === resolveAt && open.unblock.resource === wait.resource) return false;

  await openBlock(trx, ctx, {
    on,
    reason: BLOCK_QUOTA,
    detail:
      error.reason === 'model'
        ? error.message
        : error.reason === 'program'
          ? `Falta instalar el programa de ${agentName(wait.resource.split(':')[0]!)}`
          : error.reason === 'login'
            ? `La cuenta de ${agentName(wait.resource.split(':')[0]!)} ${wait.account} perdió su sesión`
            : `La cuenta de ${agentName(wait.resource.split(':')[0]!)} ${wait.account} se quedó sin cuota`,
    unblock: { resolveAt, resource: wait.resource, ...(error.window ? { window: error.window } : {}), ...(estimated ? { estimated: true } : {}) },
    payload: { ...(wait.change ? { change: wait.change } : {}), cut: !error.gated },
  });

  return true;
}

// What every tick runs first: the blocks whose reset came, and the quota
// blocks of an account that has quota again before then (a run of the same
// account measured it, the reset was estimated). `hasQuota` asks the
// registry. Returns how many it resolved.
export async function settleQuotaBlocks(trx: Querier, ctx: EventContext, hasQuota: (resource: string) => Promise<boolean>): Promise<number> {
  let resolved = await resolveDueBlocks(trx, ctx);

  const open = await trx
    .selectFrom('blocks')
    .select(['entity_type', 'entity_id', sql<string | null>`unblock->>'resource'`.as('resource')])
    .where('reason', '=', BLOCK_QUOTA)
    .where('resolved_at', 'is', null)
    .execute();

  const back = new Map<string, boolean>();
  for (const block of open) {
    if (!block.resource) continue;
    if (!back.has(block.resource)) back.set(block.resource, await hasQuota(block.resource));
    if (!back.get(block.resource)) continue;

    const on = { type: block.entity_type, id: block.entity_id };
    if (await resolveBlock(trx, ctx, on, BLOCK_QUOTA, { payload: { back: true } })) resolved++;
  }

  return resolved;
}

// Another model chosen for a level of an agent account (#1137): what
// waited on a model of that account (run-model.ts) goes on at once, not
// when its retry comes. If it's still not there, it waits again.
export async function settleModelBlocks(trx: Querier, ctx: EventContext, integration: string, account: string): Promise<number> {
  const open = await trx
    .selectFrom('blocks')
    .select(['entity_type', 'entity_id'])
    .where('reason', '=', BLOCK_QUOTA)
    .where('resolved_at', 'is', null)
    .where(sql<string>`unblock->>'resource'`, 'like', `model:${integration}:${account}:%`)
    .execute();

  let resolved = 0;
  for (const block of open)
    if (await resolveBlock(trx, ctx, { type: block.entity_type, id: block.entity_id }, BLOCK_QUOTA, { payload: { model: true } })) resolved++;

  return resolved;
}
