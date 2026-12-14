import type { AgentModel } from '../contract/agent.js';
import type { AppServerCalls } from './app-server.js';

// The models of a Codex account (#1019), as `model/list` of the app-server
// says them: they depend on its plan. Hidden ones aren't offered.

const MAX_PAGES = 10;

const str = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);

export function codexModelsOf(data: unknown): AgentModel[] {
  if (!Array.isArray(data)) return [];

  const models: AgentModel[] = [];
  for (const raw of data as any[]) {
    const value = str(raw?.model) ?? str(raw?.id);
    if (!value || raw?.hidden === true) continue;

    const efforts = Array.isArray(raw.supportedReasoningEfforts)
      ? (raw.supportedReasoningEfforts as any[]).map((e) => str(e?.reasoningEffort) ?? str(e)).filter((e): e is string => e !== undefined)
      : [];
    const defaultEffort = str(raw.defaultReasoningEffort);
    models.push({
      value,
      name: str(raw.displayName) ?? value,
      ...(raw.isDefault === true ? { default: true } : {}),
      efforts,
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  }

  return models;
}

// Every page of model/list.
export async function listCodexModels(server: AppServerCalls): Promise<AgentModel[]> {
  const data: unknown[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await server.call('model/list', cursor ? { cursor } : {});
    if (Array.isArray(result?.data)) data.push(...result.data);
    cursor = str(result?.nextCursor);
    if (!cursor) break;
  }

  return codexModelsOf(data);
}
