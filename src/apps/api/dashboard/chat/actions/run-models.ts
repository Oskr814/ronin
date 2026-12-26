import { LEVEL_NAME, LEVELS, type LevelModel } from '@platform/config/levels.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { checkRunChoice, runChoicesOf, type RunAgentChoice } from '@domains/workspaces/run-choices.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { AskedRun } from '@apps/api/dashboard/items/actions/run-choice.js';

// What Delegar a ronin runs the work with (#1137), from the chat: what its
// Modelo offers, read with `read.models`, and the one asked for in
// `work.delegate`, checked against it and said on the card.

// tone: keep, an answer to the agent.
export const NO_MODELS = 'Ese repositorio no está en ronin, o quien te escribió no puede delegar en él.';

export const notOffered = (repo: string) => `Ese agente, nivel o modelo no se ofrece para delegar en ${repo}.`;

const AGENT_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

// Two accounts of the same agent are told apart by their name, as in the dialog.
function nameOf(agent: RunAgentChoice, agents: RunAgentChoice[]): string {
  const name = AGENT_NAME[agent.integration] ?? agent.integration;

  return agents.filter((a) => a.integration === agent.integration).length > 1 ? `${name} · ${agent.account}` : name;
}

const modelText = ({ model, effort }: LevelModel) => (effort ? `${model} · ${effort}` : model);

// Only where the person may delegate, as the dialog's own read asks.
export async function readModels(person: Person, repo: string): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const entry = (await visibleRepos(person.access)).find((r) => r.productRepo.toLowerCase() === repo.toLowerCase());
  if (!entry || !can(person.access, entry.productRepo, 'acciones')) return { why: NO_MODELS };

  const { level, agents } = await runChoicesOf(entry.productRepo);
  const byDefault = agents.find((a) => a.default) ?? agents[0];

  return {
    result: {
      repo: entry.productRepo,
      default: byDefault ? { agent: byDefault.id, level } : null,
      agents: agents.map((a) => ({
        agent: a.id,
        name: nameOf(a, agents),
        // Without a model, the level isn't mapped in that account yet.
        levels: LEVELS.map((l) => ({ level: l, name: LEVEL_NAME[l], ...a.levels[l] })),
        otherModels: a.others.map((m) => ({ model: m.value, name: m.name })),
      })),
    },
  };
}

// What the card says of the one asked for, or why it can't be.
export async function runAsked(repo: string, run: AskedRun): Promise<{ note: string } | { why: string }> {
  const [checked, { agents }] = await Promise.all([checkRunChoice(repo, run), runChoicesOf(repo)]);
  const agent = agents.find((a) => a.id === checked?.agent);
  if (!checked || !agent) return { why: notOffered(repo) };

  const name = nameOf(agent, agents);
  if (!checked.level) return { note: `Corre con ${name}, con el modelo ${checked.model}.` };

  const mapped = agent.levels[checked.level];

  return {
    note: `Corre con ${name}, en ${LEVEL_NAME[checked.level]}${mapped ? ` (${modelText(mapped)})` : ''}.${checked.level === 'ultra' ? ' Gasta mucha cuota.' : ''}`,
  };
}
