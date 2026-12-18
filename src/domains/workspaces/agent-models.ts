import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { accountName } from '@platform/claude/claude-usage.js';
import { loadRepos } from '@platform/config/repos.js';
import {
  agentModelsOf,
  anyChoices,
  codexLevelChoices,
  listAgentModels,
  modelChoices,
  type AgentModelsView,
  type ModelChoices,
} from '@platform/agents/agent-models.js';
import { listWorkspaces } from './workspaces.js';
import { SettingsError } from '@platform/config/settings-store.js';

// The models of the agent accounts in Ajustes (#1019), admins only:
//   GET  /api/settings/models                          every account's list, and when it was read
//   POST /api/settings/models/<integration>/<account>  asks it again (Actualizar); the page waits for `triedAt` to come after `askedAt`
//
// The agent is asked in the runner, where the agents run
// (agent-models-worker.ts): when an account is connected, and with
// Actualizar. What it answers is kept (platform/agents/agent-models.ts).

const AGENTS = ['claude', 'codex'] as const;
export type AgentKind = (typeof AGENTS)[number];

const isAgent = (value: string): value is AgentKind => (AGENTS as readonly string[]).includes(value);

export const MODELS_WORKER = 'domains/workspaces/agent-models-worker';

export interface ModelsRequest {
  integration: AgentKind;
  account: string;
  // A Claude account's config directory, a Codex account's CODEX_HOME.
  dir: string;
}

type ConnectionConfig = { account?: unknown; claudeConfigDir?: unknown; codexHome?: unknown };

// The account's directory, from its connection or a repo that uses it; null if ronin doesn't know it.
async function accountDir(integration: AgentKind, account: string): Promise<string | null> {
  const rows = await getDb().selectFrom('connections').select('config').where('integration', '=', integration).where('disabled_at', 'is', null).execute();
  for (const row of rows) {
    const c = (row.config ?? {}) as ConnectionConfig;
    const dir = String((integration === 'claude' ? c.claudeConfigDir : c.codexHome) ?? '');
    const name = typeof c.account === 'string' && c.account ? c.account : integration === 'claude' ? accountName(dir) : '';
    if (name === account) return dir;
  }
  if (integration !== 'claude') return null;

  const entry = (await loadRepos()).find((e) => accountName(e.claudeConfigDir ?? '') === account);

  return entry ? (entry.claudeConfigDir ?? '') : null;
}

// Asks the account's models in the runner. Never throws: connecting an account doesn't wait on it.
export function launchModelsRead(request: ModelsRequest): void {
  try {
    launchWorker(MODELS_WORKER, request);
  } catch (error) {
    log.error(`modelos ${request.account}: no se pudieron pedir`, error);
  }
}

// A while after an ask or an answer: before it, an account isn't asked again.
export const ASK_AGAIN_MS = 10 * 60_000;

// When each account was last asked by readModelsOnce, in this process.
const askedAt = new Map<string, number>();

// An account whose list is wanted and isn't there (the chat's, #959): asked
// once, not on every read. Asked again only ASK_AGAIN_MS after the last
// ask, or after the last answer, if it came with no list or an error.
// Whether it asked. Never throws.
export function readModelsOnce(request: ModelsRequest, known: AgentModelsView | null, now = Date.now()): boolean {
  const key = `${request.integration}:${request.account}`;
  const last = Math.max(askedAt.get(key) ?? -Infinity, known ? Date.parse(known.triedAt) : -Infinity);
  if (now - last < ASK_AGAIN_MS) return false;

  askedAt.set(key, now);
  launchModelsRead(request);

  return true;
}

// An account just connected: its models, without anyone asking. Never throws.
export async function readModelsOnConnect(integration: AgentKind, account: string): Promise<void> {
  const dir = await accountDir(integration, account).catch(() => null);
  if (dir !== null) launchModelsRead({ integration, account, dir });
}

export async function agentModelsView(): Promise<unknown> {
  return { lists: await listAgentModels() };
}

// POST /api/settings/models/<integration>/<account>.
export async function askAgentModels(login: string, integration: string, account: string, now = new Date()): Promise<{ askedAt: string }> {
  if (!isAgent(integration)) throw new SettingsError('Ese agente no existe.', { status: 404 });

  const dir = await accountDir(integration, account);
  if (dir === null) throw new SettingsError(`No hay una cuenta ${account} de ${integration === 'claude' ? 'Claude' : 'Codex'}.`, { status: 404 });

  launchModelsRead({ integration, account, dir });
  log.info(`ajustes: ${login} pidió los modelos de la cuenta ${account}`);

  return { askedAt: now.toISOString() };
}

// What a workspace's runs may be given, with that agent: Claude's (its
// page) or Codex's (its page, #1019), its account's list when there is one.
export async function workspaceModelChoices(slug: string, kind: AgentKind = 'claude'): Promise<ModelChoices> {
  const w = (await listWorkspaces(getDb())).find((x) => x.slug === slug);
  const agents = w?.agents.filter((a) => a.integration === kind) ?? [];
  const mine = agents.find((a) => a.default) ?? agents[0];
  const list = mine?.account ? await agentModelsOf(kind, mine.account) : null;

  return kind === 'codex' ? codexLevelChoices(list?.models) : modelChoices('claude', list?.models);
}

// What a repo's runs may be given: its account's list.
export async function accountModelChoices(integration: string, account: string): Promise<ModelChoices> {
  return modelChoices(integration, (await agentModelsOf(integration, account))?.models);
}

// What a task type may be given, in every workspace: any account's.
export async function anyModelChoices(): Promise<ModelChoices> {
  return anyChoices(await listAgentModels());
}
