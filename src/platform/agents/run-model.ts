import { agentEffortFor, agentModelFor, levelFor } from '../config/config.js';
import { LEVEL_NAME, type Level } from '../config/levels.js';
import { UNKNOWN_LIMIT_RETRY_MS } from '../claude/claude-usage.js';
import { claudeModel } from '../integrations/claude/model-name.js';
import { codexSizes } from '../integrations/codex/models.js';
import { codexModel } from '../integrations/codex/process.js';
import { agentModelsOf } from './agent-models.js';
import { agentAccountText } from './agent-names.js';
import { AgentQuotaError } from './errors.js';
import { currentRepo } from './repo-context.js';
import { repoAccount } from './repo-agent.js';

// What a run goes with (#1137), as its record says it: the model by the
// agent's name for it (an alias of Claude's, a model of the Codex
// account; never one of ronin's sizes), its effort, and the level it came
// from (none: a model chosen outside the levels, run-work.ts).

export interface RunModel {
  // What goes to the agent: a size, an alias or a model.
  asked: string;
  // By the agent's name; '' when the agent picks its default.
  model: string;
  effort: string;
  level: Level | null;
}

export async function runModelFor(taskType: string): Promise<RunModel> {
  const asked = agentModelFor(taskType);
  const effort = agentEffortFor(taskType);
  const level = currentRepo()?.agent?.model ? null : levelFor(taskType);
  const { kind, account } = repoAccount();
  if (kind !== 'codex') return { asked, model: asked ? claudeModel(asked) : '', effort, level };

  const listed = (await agentModelsOf('codex', account).catch(() => null))?.models ?? [];
  const model = codexModel(asked, codexSizes(listed)) ?? listed.find((m) => m.default)?.value ?? '';

  return { asked, model, effort, level };
}

// The wait of a run whose model its account no longer has, as the agent
// said it last (Actualizar, or reading it on its own): the tasks of that
// level wait, the rest go on. It's retried in a while, and as soon as
// someone chooses another model for the level (model-levels.ts). A list
// never read, or a model it doesn't name, lets it through.
export async function staleModelWait(run: RunModel, now = new Date()): Promise<AgentQuotaError | null> {
  if (!run.model) return null;

  const { kind, account } = repoAccount();
  const list = await agentModelsOf(kind, account).catch(() => null);
  if (!list?.measuredAt || !list.models.length || list.models.some((m) => m.value === run.model)) return null;

  const what = run.level ? `las tareas de nivel ${LEVEL_NAME[run.level]}` : 'las tareas de este trabajo';

  return new AgentQuotaError(`${run.model} ya no está en ${agentAccountText(kind, account)}: ${what} esperan a que se elija otro modelo.`, {
    resetAt: new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString(),
    estimated: true,
    gated: true,
    reason: 'model',
    resource: `model:${kind}:${account}:${run.model}`,
  });
}
