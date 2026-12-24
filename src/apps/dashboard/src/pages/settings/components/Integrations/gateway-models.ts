import type { AgentModel, AgentModels, ModelsPage } from '@apps/dashboard/src/pages/settings/model.js';
import { LEVEL_NAME, LEVELS, type Level, type LevelMap } from '@apps/dashboard/src/lib/levels.js';
import { typeName } from '@apps/dashboard/src/lib/runs.js';
import { byProvider, providerName } from '../Models/ModelSelect.js';

// Which of a gateway's models are used (#1353), as its page picks them.

// The provider the agent is made for: its models go first.
export const OWN_PROVIDER: Record<string, string> = { claude: 'anthropic', codex: 'openai' };

export type Show = 'all' | 'on' | 'new';

export interface ModelGroup {
  provider: string;
  name: string;
  // Every one it has, and the ones that pass the search and the filter.
  all: AgentModel[];
  seen: AgentModel[];
}

export function modelGroups(models: AgentModel[], integration: string, search: string, passes: (m: AgentModel) => boolean): ModelGroup[] {
  const q = search.trim().toLowerCase();
  const own = OWN_PROVIDER[integration];
  const groups = byProvider(models) ?? [['other', models] as [string, AgentModel[]]];

  return groups
    .sort(([a], [b]) => Number(b === own) - Number(a === own))
    .map(([provider, all]) => {
      const name = providerName(provider);
      const found = (m: AgentModel) => !q || [m.value, m.name, name].some((text) => text.toLowerCase().includes(q));

      return { provider, name, all, seen: all.filter((m) => found(m) && passes(m)) };
    })
    .filter((g) => g.seen.length);
}

export interface ModelUse {
  // The level to change to stop using it.
  level: Level;
  text: string;
}

// Where a model is used: its levels, and the workspace's exceptions that run
// with them (an Ultra without its own model is Avanzado).
export function modelUse(value: string, integration: string, levels: LevelMap, exceptions: ModelsPage['exceptions']): ModelUse | null {
  const mine = LEVELS.filter((l) => levels[l]?.model === value);
  if (!mine.length) return null;

  const levelOf = (l: Level): Level => (l === 'ultra' && !levels.ultra ? 'advanced' : l);
  const tasks = exceptions.filter((e) => !e.ronin && e.integration === integration && mine.includes(levelOf(e.level))).map((e) => typeName(e.task));
  const names = mine.map((l) => LEVEL_NAME[l]).join(' y ');
  const level = `${mine.length > 1 ? 'niveles' : 'nivel'} ${names}`;
  if (!tasks.length) return { level: mine[0]!, text: level };

  return { level: mine[0]!, text: `${level}, con ${tasks.length > 1 ? 'las excepciones' : 'la excepción'} de ${tasks.join(', ')}` };
}

// «6 de 45 modelos», or all of them while nobody has picked.
export function modelCount(list: Pick<AgentModels, 'models' | 'chosen'> | null, live: number): string {
  if (list?.chosen) return `${list.chosen.length} de ${list.models.length} modelos`;

  return `${live} modelo${live === 1 ? '' : 's'}`;
}
