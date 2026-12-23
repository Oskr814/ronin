import type { Querier } from '@platform/integrations/registry/credentials.js';
import { agentAccountOf } from '@platform/config/repos-store.js';

// A Claude account joins a workspace with its levels already said (#1137):
// its aliases, which name today's model (opus, sonnet), are what ronin ran
// with before levels existed (LEVEL_SIZES). Without them its workspace
// would stop taking work until someone chose. Codex's models change with
// its plan: its levels are chosen on its page. Ones it already has stay.
const CLAUDE_LEVELS = [
  { level: 'fast', model: 'sonnet', effort: 'low' },
  { level: 'balanced', model: 'sonnet', effort: 'medium' },
  { level: 'advanced', model: 'opus', effort: 'high' },
] as const;

export async function seedClaudeLevels(db: Querier, connectionId: string, by: string): Promise<void> {
  const connection = await db.selectFrom('connections').select(['integration', 'config', 'credential_kind']).where('id', '=', connectionId).executeTakeFirst();
  if (connection?.integration !== 'claude') return;
  // A gateway's models are its own (#1302): its levels, the person chooses them when connecting it.
  if (connection.credential_kind === 'gateway') return;

  const account = agentAccountOf('claude', connection.config);
  await db
    .insertInto('agent_levels')
    .values(CLAUDE_LEVELS.map((l) => ({ integration: 'claude', account, ...l, updated_by: by })))
    .onConflict((oc) => oc.columns(['integration', 'account', 'level']).doNothing())
    .execute();
}
