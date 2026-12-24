import { getDb } from '../db/db.js';
import { log } from '../logger.js';
import { EFFORTS, MODELS } from '../config/settings.js';
import type { AgentIntegration, AgentModel } from '../integrations/contract/agent.js';
import { smallCodexModel } from '../integrations/codex/models.js';

// The models of each agent account (#1019): what the agent said it has the
// last time ronin asked (AgentIntegration.models, which spends no quota),
// kept in agent_models so Ajustes doesn't ask the agent each time it opens.
// Asked when the account is connected and with Actualizar
// (domains/workspaces/agent-models.ts), in the runner, where the agents run.
//
// The list is also what a model chosen in Ajustes is checked against
// (modelChoices): without one yet, ronin's own names.

export interface AgentModelsView {
  integration: string;
  account: string;
  // Every one it has, picked or not.
  models: AgentModel[];
  // The ones used (#1353), picked in a gateway's page; null while nobody
  // has: all of them.
  chosen: string[] | null;
  // The ones that came after the last pick, not used.
  fresh: string[];
  // When that list was read; null if it never was.
  measuredAt: string | null;
  // The last time it was asked, and why it failed, if it did: the list stays as it was.
  triedAt: string;
  error: string | null;
  // A Codex account's small model (#1048): what its fast and normal levels
  // run with when none is chosen. Null without one, and for Claude.
  small: string | null;
}

type Row = {
  integration: string;
  account: string;
  models: unknown;
  chosen: unknown;
  seen: unknown;
  measured_at: Date | null;
  tried_at: Date;
  error: string | null;
};

const modelsOf = (row: Row): AgentModel[] => (Array.isArray(row.models) ? (row.models as AgentModel[]) : []);

// The ones used and the new ones. A pick whose models are all gone from the
// list says nothing any more: all of them again.
function pickOf(row: Row): Pick<AgentModelsView, 'chosen' | 'fresh'> {
  if (!Array.isArray(row.chosen)) return { chosen: null, fresh: [] };

  const values = modelsOf(row).map((m) => m.value);
  const picked = new Set(row.chosen);
  const seen = new Set(Array.isArray(row.seen) ? row.seen : []);
  const chosen = values.filter((v) => picked.has(v));
  if (!chosen.length) return { chosen: null, fresh: [] };

  return { chosen, fresh: values.filter((v) => !picked.has(v) && !seen.has(v)) };
}

const viewOf = (row: Row): AgentModelsView => ({
  integration: row.integration,
  account: row.account,
  models: modelsOf(row),
  ...pickOf(row),
  small: row.integration === 'codex' ? smallCodexModel(modelsOf(row)) : null,
  measuredAt: row.measured_at ? new Date(row.measured_at).toISOString() : null,
  triedAt: new Date(row.tried_at).toISOString(),
  error: row.error,
});

export async function listAgentModels(): Promise<AgentModelsView[]> {
  const rows = await getDb().selectFrom('agent_models').selectAll().orderBy('integration').orderBy('account').execute();

  return rows.map(viewOf);
}

export async function agentModelsOf(integration: string, account: string): Promise<AgentModelsView | null> {
  const row = await getDb().selectFrom('agent_models').selectAll().where('integration', '=', integration).where('account', '=', account).executeTakeFirst();

  return row ? viewOf(row) : null;
}

// The models offered to choose from (#1353): the ones used.
export function offeredModels(list: Pick<AgentModelsView, 'models' | 'chosen'> | null | undefined): AgentModel[] {
  const chosen = list?.chosen;

  return chosen ? list.models.filter((m) => chosen.includes(m.value)) : (list?.models ?? []);
}

export async function chooseAgentModels(integration: string, account: string, pick: { chosen: string[]; seen: string[] }): Promise<void> {
  await getDb()
    .updateTable('agent_models')
    .set({ chosen: JSON.stringify(pick.chosen), seen: JSON.stringify(pick.seen) })
    .where('integration', '=', integration)
    .where('account', '=', account)
    .execute();
}

// What came back: the list, or why there's none. A failure keeps the last list.
export async function recordAgentModels(
  integration: string,
  account: string,
  outcome: { models: AgentModel[] } | { error: string },
  at = new Date(),
): Promise<void> {
  const triedAt = at.toISOString();
  const db = getDb();
  if ('models' in outcome) {
    const values = { models: JSON.stringify(outcome.models), measured_at: triedAt, tried_at: triedAt, error: null };
    await db
      .insertInto('agent_models')
      .values({ integration, account, ...values })
      .onConflict((oc) => oc.columns(['integration', 'account']).doUpdateSet(values))
      .execute();
    return;
  }

  const values = { tried_at: triedAt, error: outcome.error.slice(0, 500) };
  await db
    .insertInto('agent_models')
    .values({ integration, account, models: '[]', ...values })
    .onConflict((oc) => oc.columns(['integration', 'account']).doUpdateSet(values))
    .execute();
}

// Asks the agent and keeps what it said. Never throws: a failure is kept too.
export async function readAgentModels(agent: AgentIntegration, integration: string, account: string, now: () => Date = () => new Date()): Promise<void> {
  try {
    const models = await agent.models();
    await recordAgentModels(integration, account, { models }, now());
    log.info(`modelos ${account}: ${models.length} de ${integration}`);
  } catch (error) {
    log.error(`modelos ${account}: no se pudieron leer`, error);
    await recordAgentModels(integration, account, { error: (error as Error).message }, now()).catch((e) =>
      log.error(`modelos ${account}: no se pudo guardar el error`, e),
    );
  }
}

export interface ModelChoices {
  models: string[];
  efforts: string[];
}

// What may be chosen with an account's list: its models and their efforts.
// A Codex account also takes ronin's names, which its connection maps to
// its own (config.models). Without a list, ronin's names.
export function modelChoices(integration: string, list: readonly AgentModel[] | null | undefined): ModelChoices {
  if (!list?.length) return { models: MODELS, efforts: EFFORTS };

  const values = list.map((m) => m.value);
  const efforts = [...new Set(list.flatMap((m) => m.efforts))];

  return {
    models: integration === 'codex' ? [...new Set([...MODELS, ...values])] : values,
    efforts: efforts.length ? efforts : EFFORTS,
  };
}

// Codex's own efforts (codex-cli 0.175.0), while its account's list hasn't been read.
export const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

// What a Codex workspace's levels may be given (#1019), on its Codex page:
// only its account's models, which go to codex as they are. Without a list
// none yet, only the effort.
export function codexLevelChoices(list: readonly AgentModel[] | null | undefined): ModelChoices {
  if (!list?.length) return { models: [], efforts: CODEX_EFFORTS };

  const efforts = [...new Set(list.flatMap((m) => m.efforts))];

  return { models: list.map((m) => m.value), efforts: efforts.length ? efforts : CODEX_EFFORTS };
}
