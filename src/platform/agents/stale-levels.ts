import type { Querier } from '../integrations/registry/credentials.js';
import { isLevel, type Level } from '../config/levels.js';
import { agentAccountOf } from '../config/repos-store.js';

// The levels of an agent account whose model it no longer has, as the
// agent said it last (#1137): their tasks wait (run-model.ts), and the
// dashboard says so above every page. A list never read says nothing.
export interface StaleLevel {
  level: Level;
  model: string;
  integration: string;
  account: string;
}

export async function staleLevelsOf(db: Querier, connectionId: string | null | undefined): Promise<StaleLevel[]> {
  if (!connectionId) return [];

  const agent = await db.selectFrom('connections').select(['integration', 'config']).where('id', '=', connectionId).executeTakeFirst();
  if (!agent) return [];

  const account = agentAccountOf(agent.integration, agent.config);
  const [levels, list] = await Promise.all([
    db.selectFrom('agent_levels').select(['level', 'model']).where('integration', '=', agent.integration).where('account', '=', account).execute(),
    db
      .selectFrom('agent_models')
      .select(['models', 'measured_at'])
      .where('integration', '=', agent.integration)
      .where('account', '=', account)
      .executeTakeFirst(),
  ]);
  const models = Array.isArray(list?.models) ? (list.models as Array<{ value?: unknown }>).map((m) => m.value) : [];
  if (!list?.measured_at || !models.length) return [];

  return levels
    .filter((l) => isLevel(l.level) && !models.includes(l.model))
    .map((l) => ({ level: l.level as Level, model: l.model, integration: agent.integration, account }));
}
