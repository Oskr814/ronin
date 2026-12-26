import type { Db } from '@platform/db/db.js';
import { workRunOf } from '@platform/agents/work-run.js';
import { recordEvent } from './work/events.js';
import { resolveBlock } from './work/blocks.js';
import type { EventContext } from './work/types.js';
import { BLOCK_QUOTA } from './keys.js';
import { writeWorkRun } from './work-run.js';
import { userOf } from './writes-rows.js';

// A work that waits for its agent's quota goes on with another agent of its
// workspace, as a person asked: every run of it from now on. It keeps its
// level, which each account maps to one of its models; a model chosen
// outside the levels is the other account's, and goes. False when the work
// isn't there.
export async function switchWorkAgent(db: Db, workId: string, agent: string, login: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const work = await trx.selectFrom('works').select(['options', 'agent_connection_id']).where('id', '=', workId).forUpdate().executeTakeFirst();
    if (!work) return false;

    const user = await userOf(trx, login);
    const ctx: EventContext = { source: 'dashboard', onBehalfOf: user };
    const on = { type: 'work' as const, id: workId };
    const level = workRunOf(work.options)?.level;

    await writeWorkRun(trx, workId, { agent, ...(level ? { level } : {}) });
    await recordEvent(trx, ctx, { entity: on, kind: 'work.agent', payload: { from: work.agent_connection_id, to: agent } });
    await resolveBlock(trx, ctx, on, BLOCK_QUOTA, { by: user, payload: { agent } });

    return true;
  });
}
