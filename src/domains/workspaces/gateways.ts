import { requireProgram } from './programs.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { notifyChange } from '@platform/events/changes.js';
import { recordAgentModels } from '@platform/agents/agent-models.js';
import { agentQuotaKey } from '@platform/agents/agent-names.js';
import { quotaFor, recordQuota } from '@platform/quotas/quotas.js';
import { agentGatewayOf } from '@platform/claude/claude-tokens.js';
import { removeConnectionCredential, setConnectionCredential, type Querier } from '@platform/integrations/registry/credentials.js';
import {
  agentGatewayModels,
  GATEWAY_KIND,
  GatewayError,
  gatewayBaseUrl,
  gatewayBudget,
  gatewayModels,
  type Gateway,
  type GatewayBudget,
} from '@platform/integrations/claude/gateway.js';
import type { AgentModel } from '@platform/integrations/contract/agent.js';
import { listWorkspaces, setWorkspaceAgent, WorkspaceError, type WorkspaceView } from './workspaces.js';
import { record, SettingsError } from './settings.js';

// A workspace's Claude or Codex through a gateway (#1302): a connection of
// the agent's of its own, with the gateway's URL and a key, which ronin checks and asks
// for its models before keeping it. Its account (gateway-<id>) holds its
// levels and its quota, as an account with a subscription does.

const WHAT = 'Workspaces';
const AGENTS: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const MAX_NAME = 60;
const MAX_KEY = 4_000;

type Fetch = typeof fetch;

// What a person sees when the gateway can't be used, in words.
export function gatewayErrorText(error: unknown): string {
  if (!(error instanceof GatewayError)) return `No se pudo probar el gateway: ${(error as Error).message}.`;
  if (error.reason === 'unauthorized') return `${capital(error.message)}. Revísala y vuelve a intentarlo.`;
  if (error.reason === 'unreachable') return 'El gateway no responde en esa URL. Revísala y vuelve a intentarlo.';

  return `${capital(error.message)}.`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

async function run<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } catch (error) {
    if (error instanceof WorkspaceError) throw new SettingsError(error.message, { status: error.status });
    throw error;
  }
}

export async function workspaceOf(db: Querier, slug: string): Promise<WorkspaceView> {
  const w = (await listWorkspaces(db)).find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`No hay un workspace ${slug}.`, { status: 404 });

  return w;
}

export function gatewayOf(w: WorkspaceView, id: string) {
  const agent = w.agents.find((a) => a.id === String(id) && a.kind === GATEWAY_KIND);
  if (!agent?.account) throw new SettingsError(`${w.name} no tiene ese gateway.`, { status: 404 });

  return agent as typeof agent & { account: string };
}

// The gateway's models, which also checks its URL and its key.
async function probe(integration: string, gateway: Gateway, fetcher: Fetch): Promise<AgentModel[]> {
  try {
    const models = await agentGatewayModels(integration, gateway, fetcher);
    if (!models.length) throw new SettingsError('El gateway no tiene modelos: agrega al menos uno en el gateway y vuelve a intentarlo.');

    return models;
  } catch (error) {
    if (error instanceof SettingsError) throw error;
    throw new SettingsError(gatewayErrorText(error), { status: 409 });
  }
}

function fieldsOf(body: Record<string, unknown>, editing = false): { name?: string; baseUrl?: string; key?: string } {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (!editing && !name) throw new SettingsError('Falta el nombre de la conexión.');
  if (name.length > MAX_NAME) throw new SettingsError(`El nombre va hasta ${MAX_NAME} caracteres.`);
  if (!editing && !url) throw new SettingsError('Falta la URL del gateway.');
  const baseUrl = url ? gatewayBaseUrl(url) : null;
  if (url && !baseUrl) throw new SettingsError('Esa URL no sirve: va con https:// o http://, como https://gateway.example.com.');
  if (!editing && !key) throw new SettingsError('Falta la clave del gateway.');
  if (key.length > MAX_KEY || /\s/.test(key)) throw new SettingsError('Esa clave no sirve: va en una línea, sin espacios.');

  return { ...(name ? { name } : {}), ...(baseUrl ? { baseUrl } : {}), ...(key ? { key } : {}) };
}

// Checked, then kept: the connection, its key sealed, in the workspace, and
// the gateway's models as its account's.
export async function connectWorkspaceGateway(login: string, slug: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<{ id: string }> {
  const db = getDb();
  await workspaceOf(db, slug);
  const { name, baseUrl, key } = fieldsOf(body) as Required<ReturnType<typeof fieldsOf>>;
  const integration = body.agent ?? 'claude';
  if (typeof integration !== 'string' || !AGENTS[integration]) throw new SettingsError('Un gateway se conecta a Claude o a Codex.');
  requireProgram(integration);
  if (!config.connectionsKey) throw new SettingsError('Falta RONIN_CONNECTIONS_KEY en .env: sin ella ronin no puede guardar la clave.', { status: 409 });

  const models = await probe(integration, { baseUrl, key }, fetcher);
  const id = await db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto('connections')
      .values({
        integration,
        name,
        roles: ['agent'],
        actor_profile: 'service_account',
        credential_kind: GATEWAY_KIND,
        config: JSON.stringify({ baseUrl }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const account = `gateway-${row.id}`;
    await trx
      .updateTable('connections')
      .set({ config: JSON.stringify({ account, baseUrl }) })
      .where('id', '=', row.id)
      .execute();

    return String(row.id);
  });
  await setConnectionCredential(db, id, key, config.connectionsKey, login);
  await run(() => setWorkspaceAgent(db, slug, id, true, login));
  await recordAgentModels(integration, `gateway-${id}`, { models });
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${slug} · ${AGENTS[integration]}`, from: 'sin gateway', to: `${name} (${baseUrl}), conectado` });

  return { id };
}

// A new URL, key or name: checked again with what changes, then kept.
export async function editWorkspaceGateway(
  login: string,
  slug: string,
  id: string,
  body: Record<string, unknown>,
  fetcher: Fetch = fetch,
): Promise<{ id: string }> {
  const db = getDb();
  const w = await workspaceOf(db, slug);
  const agent = gatewayOf(w, id);
  const changed = fieldsOf(body, true);
  const current = await agentGatewayOf(agent.integration, agent.account);
  const next = { baseUrl: changed.baseUrl ?? current?.baseUrl ?? agent.baseUrl ?? '', key: changed.key ?? current?.key ?? '' };
  if (!next.key) throw new SettingsError('Falta la clave del gateway.');

  const models = changed.baseUrl || changed.key ? await probe(agent.integration, next, fetcher) : null;
  await db
    .updateTable('connections')
    .set({ ...(changed.name ? { name: changed.name } : {}), config: JSON.stringify({ account: agent.account, baseUrl: next.baseUrl }) })
    .where('id', '=', id)
    .execute();
  if (changed.key) await setConnectionCredential(db, id, changed.key, config.connectionsKey, login);
  if (models) {
    await recordAgentModels(agent.integration, agent.account, { models });
    await available(agent.integration, agent.account);
  }
  notifyChange({ type: 'workspaces' });
  await record({
    login,
    what: `${WHAT} · ${slug} · ${AGENTS[agent.integration]}`,
    from: agent.name,
    to: `${changed.name ?? agent.name} (${next.baseUrl}), editado`,
  });

  return { id };
}

// The account can take work again: what waited on the gateway goes on.
async function available(integration: string, account: string): Promise<void> {
  await recordQuota({
    resource: agentQuotaKey(integration, account),
    state: 'available',
    source: `${integration}-gateway`,
    measuredAt: new Date().toISOString(),
  });
}

export interface GatewayState {
  id: string;
  baseUrl: string;
  models: number;
  // What the key spent and may spend, when the gateway says.
  budget: GatewayBudget | null;
  // 'ok'; 'out' when the key has no budget left or the gateway turned it
  // down (until resetAt); 'down' when it doesn't answer or refuses the key.
  state: 'ok' | 'out' | 'down';
  resetAt: string | null;
  error: string | null;
}

async function stateOf(id: string, integration: string, account: string, fetcher: Fetch): Promise<GatewayState> {
  const gateway = await agentGatewayOf(integration, account);
  if (!gateway)
    return {
      id,
      baseUrl: '',
      models: 0,
      budget: null,
      state: 'down',
      resetAt: null,
      error: 'La clave del gateway no se puede abrir: vuelve a pegarla con Editar.',
    };

  const quota = await quotaFor(agentQuotaKey(integration, account));
  try {
    const [models, budget] = await Promise.all([gatewayModels(gateway, fetcher), gatewayBudget(gateway, fetcher)]);
    const spent = budget !== null && budget.spent >= budget.max;
    const out = spent || quota.state === 'exhausted';

    return {
      id,
      baseUrl: gateway.baseUrl,
      models: models.length,
      budget,
      state: out ? 'out' : 'ok',
      resetAt: !spent && quota.state === 'exhausted' ? (quota.resetAt ?? null) : null,
      error: null,
    };
  } catch (error) {
    return { id, baseUrl: gateway.baseUrl, models: 0, budget: null, state: 'down', resetAt: null, error: gatewayErrorText(error) };
  }
}

// How the gateway is now: asked to it, not kept.
export async function workspaceGatewayState(slug: string, id: string, fetcher: Fetch = fetch): Promise<GatewayState> {
  const agent = gatewayOf(await workspaceOf(getDb(), slug), id);

  return stateOf(String(id), agent.integration, agent.account, fetcher);
}

// Volver a probar: when it answers and has budget, its account takes work again.
export async function checkWorkspaceGateway(login: string, slug: string, id: string, fetcher: Fetch = fetch): Promise<GatewayState> {
  const agent = gatewayOf(await workspaceOf(getDb(), slug), id);
  const gateway = await agentGatewayOf(agent.integration, agent.account);
  const models = gateway ? await agentGatewayModels(agent.integration, gateway, fetcher).catch(() => null) : null;
  const budget = gateway && models ? await gatewayBudget(gateway, fetcher) : null;
  if (models && !(budget && budget.spent >= budget.max)) {
    await recordAgentModels(agent.integration, agent.account, { models });
    await available(agent.integration, agent.account);
    notifyChange({ type: 'workspaces' });
    await record({ login, what: `${WHAT} · ${slug} · ${AGENTS[agent.integration]}`, from: `${agent.name}, sin poder usarse`, to: `${agent.name}, responde` });
  }

  return stateOf(String(id), agent.integration, agent.account, fetcher);
}

// Out of the workspace; its key too, unless another workspace uses it.
export async function removeWorkspaceGateway(login: string, slug: string, id: string): Promise<void> {
  const db = getDb();
  const all = await listWorkspaces(db);
  const w = all.find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`No hay un workspace ${slug}.`, { status: 404 });

  const agent = gatewayOf(w, id);
  const shared = all.some((x) => x.slug !== slug && x.agents.some((a) => a.id === agent.id));
  await run(() => setWorkspaceAgent(db, slug, agent.id, false, login));
  if (!shared) {
    await removeConnectionCredential(db, agent.id, login);
    await db.updateTable('connections').set({ disabled_at: new Date() }).where('id', '=', agent.id).execute();
  }
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${slug} · ${AGENTS[agent.integration]}`, from: agent.name, to: 'quitado' });
}
