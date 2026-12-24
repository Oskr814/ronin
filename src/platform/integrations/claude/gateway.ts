import type { AgentModel } from '../contract/agent.js';

// A gateway in front of the models (#1302): any proxy that speaks
// Anthropic's API, such as LiteLLM. `claude` runs against it with
// ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN (process.ts's
// withClaudeConfig); what it has and what it spends, ronin asks it here, by
// HTTP. Every gateway lists its models (/v1/models); only some say who
// serves each one (LiteLLM's /model/info) and what the key has spent
// (LiteLLM's /key/info): without them, a model's provider comes from its
// name and the key's limit shows when the gateway turns a call down.

export const GATEWAY_KIND = 'gateway';

export interface Gateway {
  baseUrl: string;
  key: string;
  // What Claude's aliases are on this gateway, from the account's levels:
  // claude resolves opus, sonnet and haiku (and ronin's sizes, its
  // subagents', its own background calls) to Anthropic's ids, which a
  // gateway may name otherwise.
  aliases?: { opus?: string; sonnet?: string; haiku?: string };
}

// A run through a gateway: claude talks to its URL with its key, in a config
// of the run's own (or the conversation's, kept), never an account's login.
export function gatewayEnv(env: NodeJS.ProcessEnv, gateway: Gateway, dir: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: gateway.baseUrl, ANTHROPIC_AUTH_TOKEN: gateway.key };
  const { opus, sonnet, haiku } = gateway.aliases ?? {};
  if (opus) out.ANTHROPIC_DEFAULT_OPUS_MODEL = opus;
  if (sonnet) out.ANTHROPIC_DEFAULT_SONNET_MODEL = sonnet;
  if (haiku) out.ANTHROPIC_DEFAULT_HAIKU_MODEL = haiku;
  delete out.CLAUDE_CODE_OAUTH_TOKEN;
  delete out.ANTHROPIC_API_KEY;

  return out;
}

export interface GatewayBudget {
  spent: number;
  max: number;
}

// Why the gateway can't be used: its key is refused, or it doesn't answer.
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly reason: 'unauthorized' | 'unreachable' | 'invalid',
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

type Fetch = typeof fetch;

const TIMEOUT_MS = 15_000;
// Effort is Claude's: a model of another provider runs without it.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// What a person types: with or without its trailing slash, never a path to /v1.
export function gatewayBaseUrl(typed: unknown): string | null {
  if (typeof typed !== 'string') return null;

  const trimmed = typed.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

    return trimmed;
  } catch {
    return null;
  }
}

async function call(gateway: Gateway, path: string, fetcher: Fetch): Promise<Response> {
  try {
    return await fetcher(`${gateway.baseUrl}${path}`, {
      headers: { authorization: `Bearer ${gateway.key}`, 'x-api-key': gateway.key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new GatewayError(`el gateway no responde: ${(error as Error).message}`, 'unreachable');
  }
}

// Who serves a model, from its name when the gateway doesn't say.
export function providerOfName(id: string): string {
  const name = id.toLowerCase();
  if (/claude|opus|sonnet|haiku/.test(name)) return 'anthropic';

  // Routed: «openai/gpt-5», «gemini/gemini-2.5-pro».
  const slash = name.indexOf('/');
  if (slash > 0) return name.slice(0, slash);
  if (/^(gpt|o\d|chatgpt|codex)/.test(name)) return 'openai';
  if (/gemini/.test(name)) return 'gemini';

  return 'other';
}

// LiteLLM's: model_name → its provider (litellm_provider, or the prefix of litellm_params.model).
async function providers(gateway: Gateway, fetcher: Fetch): Promise<Map<string, string>> {
  const response = await call(gateway, '/model/info', fetcher).catch(() => null);
  if (!response?.ok) return new Map();

  const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
  const out = new Map<string, string>();
  for (const entry of Array.isArray(body?.data) ? body.data : []) {
    const e = entry as { model_name?: unknown; model_info?: { litellm_provider?: unknown }; litellm_params?: { model?: unknown } };
    if (typeof e.model_name !== 'string') continue;

    const declared = typeof e.model_info?.litellm_provider === 'string' ? e.model_info.litellm_provider : null;
    const routed = typeof e.litellm_params?.model === 'string' ? providerOfName(e.litellm_params.model) : null;
    out.set(e.model_name, declared ?? routed ?? providerOfName(e.model_name));
  }

  return out;
}

// The gateway's models, each with who serves it. A refused key or a gateway
// that doesn't answer throws GatewayError; it's also what checks a connection.
export async function gatewayModels(gateway: Gateway, fetcher: Fetch = fetch): Promise<AgentModel[]> {
  const response = await call(gateway, '/v1/models', fetcher);
  if (response.status === 401 || response.status === 403)
    throw new GatewayError(`el gateway respondió ${response.status}: la clave no es válida`, 'unauthorized');
  if (!response.ok) throw new GatewayError(`el gateway respondió ${response.status} al pedir sus modelos`, 'invalid');

  const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!Array.isArray(body?.data)) throw new GatewayError('el gateway no dio una lista de modelos', 'invalid');

  const byName = await providers(gateway, fetcher);
  const models: AgentModel[] = [];
  for (const entry of body.data) {
    const e = entry as { id?: unknown; display_name?: unknown };
    if (typeof e.id !== 'string' || !e.id) continue;

    const provider = byName.get(e.id) ?? providerOfName(e.id);
    models.push({
      value: e.id,
      name: typeof e.display_name === 'string' && e.display_name ? e.display_name : e.id,
      provider,
      efforts: provider === 'anthropic' ? CLAUDE_EFFORTS : [],
    });
  }

  return models;
}

// What the key has spent and may spend, when the gateway says (LiteLLM);
// null when it doesn't, or the key has no limit.
export async function gatewayBudget(gateway: Gateway, fetcher: Fetch = fetch): Promise<GatewayBudget | null> {
  const response = await call(gateway, '/key/info', fetcher).catch(() => null);
  if (!response?.ok) return null;

  const body = (await response.json().catch(() => null)) as { info?: { spend?: unknown; max_budget?: unknown } } | null;
  const spent = Number(body?.info?.spend);
  const max = Number(body?.info?.max_budget);
  if (!Number.isFinite(spent) || !Number.isFinite(max) || max <= 0) return null;

  return { spent, max };
}

// A run's failure that is the gateway turning the key down for its limit:
// a 429, or a budget the key went over (LiteLLM answers that with a 400).
export const GATEWAY_LIMIT_PATTERN = /\b429\b|rate.?limit|budget[^\n]{0,40}exceed|exceeded[^\n]{0,40}budget|insufficient_quota/i;

// A gateway gives no reset with its limit: the account is tried again after this.
export const GATEWAY_RETRY_MS = 30 * 60_000;

// The efforts an OpenAI model takes with Codex through a gateway: the gateway doesn't say them.
const CODEX_EFFORTS = ['low', 'medium', 'high'];

// The models of a gateway as an agent offers them (#1302): Claude's efforts
// for Anthropic's with Claude, Codex's for OpenAI's with Codex.
export async function agentGatewayModels(integration: string, gateway: Gateway, fetcher: typeof fetch = fetch): Promise<AgentModel[]> {
  const models = await gatewayModels(gateway, fetcher);
  if (integration !== 'codex') return models;

  return models.map((m) => ({ ...m, efforts: m.provider === 'openai' ? CODEX_EFFORTS : [] }));
}
