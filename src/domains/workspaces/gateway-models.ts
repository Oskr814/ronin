import { getDb } from '@platform/db/db.js';
import { notifyChange } from '@platform/events/changes.js';
import { agentModelsOf, chooseAgentModels } from '@platform/agents/agent-models.js';
import { LEVEL_NAME, LEVELS } from '@platform/config/levels.js';
import { gatewayOf, workspaceOf } from './gateways.js';
import { levelsOf } from './model-levels.js';
import { record, SettingsError } from './settings.js';

// Which of a gateway's models are used (#1353):
//   POST /api/settings/workspaces/<slug>/gateways/<id>/models  { models }: the ones picked, at least one
//
// The chat, Delegar a ronin and the levels offer those only. One a level
// runs with stays until the level has another; an exception is of a level,
// so it's covered by it.

export async function chooseGatewayModels(login: string, slug: string, id: string, body: Record<string, unknown>): Promise<void> {
  const agent = gatewayOf(await workspaceOf(getDb(), slug), id);
  const list = await agentModelsOf(agent.integration, agent.account);
  if (!list?.models.length) throw new SettingsError('Todavía no se leyeron los modelos de este gateway.', { status: 409 });

  const asked = new Set(Array.isArray(body.models) ? body.models : []);
  const chosen = list.models.map((m) => m.value).filter((value) => asked.has(value));
  if (!chosen.length) throw new SettingsError('Elige al menos un modelo.');
  if (chosen.length < asked.size)
    throw new SettingsError('Uno de esos modelos ya no está en el gateway. Actualiza la lista y vuelve a elegir.', { status: 409 });

  const levels = await levelsOf(agent.integration, agent.account);
  const listed = new Set(list.models.map((m) => m.value));
  const used = LEVELS.find((level) => {
    const model = levels[level]?.model;

    return model !== undefined && listed.has(model) && !asked.has(model);
  });
  if (used)
    throw new SettingsError(`${levels[used]!.model} no se puede quitar: es el modelo de ${LEVEL_NAME[used]}. Elige antes otro para ese nivel.`, {
      status: 409,
    });

  await chooseAgentModels(agent.integration, agent.account, { chosen, seen: list.models.map((m) => m.value) });
  notifyChange({ type: 'workspaces' });
  const total = list.models.length;
  await record({
    login,
    what: `Workspaces · ${slug} · ${agent.name} · modelos`,
    from: list.chosen ? `${list.chosen.length} de ${total}` : `todos (${total})`,
    to: `${chosen.length} de ${total}`,
  });
}
