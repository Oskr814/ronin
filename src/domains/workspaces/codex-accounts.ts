import { requireProgram } from './programs.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { notifyChange } from '@platform/events/changes.js';
import { loginBack } from '@platform/agents/agent-login.js';
import { quotaFor, quotaRecord } from '@platform/quotas/quotas.js';
import { accountHome, CodexLoginMissingError } from '@platform/integrations/codex/home.js';
import { codexPlanName, newAccountHome, readCodexAccount, readCodexAuth } from '@platform/integrations/codex/account.js';
import { cancelCodexLogin, codexLogin, startCodexLogin, type CodexLoginState } from '@platform/integrations/codex/login.js';
import { codexQuotaKey, recordCodexUsage, type CodexWindow } from '@platform/integrations/codex/quota.js';
import { listWorkspaces, setWorkspaceAgent } from './workspaces.js';
import { useCodexAgent } from './connections.js';
import { GATEWAY_KIND } from '@platform/integrations/claude/gateway.js';
import { record, SettingsError } from './settings.js';
import { readModelsOnConnect } from './agent-models.js';
import { recordAgentModels } from '@platform/agents/agent-models.js';

// Ajustes → a workspace → Codex (#1019), admins only:
//   GET  /api/settings/codex                          the installation's Codex accounts: login, plan, windows
//   POST /api/settings/workspaces/<slug>/codex/login  { account }: `codex login --device-auth` for it, into the workspace
//   GET  /api/settings/codex/<account>/login          how that login is going
//   POST /api/settings/codex/<account>/login/cancel   stops it
//   POST /api/settings/workspaces/<slug>/codex        { account }: an account already signed in, into the workspace
//   POST /api/settings/workspaces/<slug>/codex/remove the workspace's Codex out: its other agent runs its tasks
//   POST /api/settings/codex/<account>/quota          its windows and its models asked again to codex, without spending quota
//
// A Codex account is the installation's, like a Claude one: its login is a
// folder (its CODEX_HOME, in the /codex volume with Docker), and any
// workspace can use it. Its connection says where (config.codexHome).

export interface CodexAccountView {
  connection: string;
  account: string;
  workspaces: string[];
  // Whether its folder has a login.
  signedIn: boolean;
  email: string | null;
  // «ChatGPT Plus», as codex says it.
  plan: string | null;
  // What codex last measured (#1007): its windows, and whether it's out.
  quota: {
    state: 'available' | 'exhausted' | 'unknown';
    resetAt?: string;
    resetEstimated?: boolean;
    measuredAt?: string;
    windows: CodexWindow[];
  } | null;
  // Since when a run found it without its login (agent-login.ts).
  lostAt: string | null;
  login: CodexLoginState | null;
}

const ACCOUNT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BAD_ACCOUNT = 'el nombre de la cuenta va en minúsculas, números y guiones';
const WHAT = 'Workspaces';

interface Row {
  id: string;
  account: string;
  codexHome: string;
}

async function codexRows(): Promise<Row[]> {
  const rows = await getDb()
    .selectFrom('connections')
    .select(['id', 'config'])
    .where('integration', '=', 'codex')
    .where('disabled_at', 'is', null)
    // A gateway has no login: it's on the workspace's own page (gateways.ts).
    .where((eb) => eb.or([eb('credential_kind', 'is', null), eb('credential_kind', '!=', GATEWAY_KIND)]))
    .orderBy('name')
    .execute();

  return rows.flatMap((r) => {
    const c = (r.config ?? {}) as { account?: unknown; codexHome?: unknown };
    return typeof c.account === 'string' ? [{ id: r.id, account: c.account, codexHome: typeof c.codexHome === 'string' ? c.codexHome : '' }] : [];
  });
}

async function accountView(row: Row, workspaces: Array<{ slug: string; agents: Array<{ id: string }> }>): Promise<CodexAccountView> {
  const [auth, raw, now] = await Promise.all([readCodexAuth(row.codexHome), quotaRecord(codexQuotaKey(row.account)), quotaFor(codexQuotaKey(row.account))]);
  const windows = Array.isArray(raw?.windows) ? (raw.windows as CodexWindow[]) : [];
  const measured = raw && raw.reason !== 'login' ? raw.measuredAt : undefined;
  const plan = (typeof raw?.plan === 'string' ? raw.plan : null) ?? auth?.plan ?? null;
  const quota =
    raw && (windows.length || now.state === 'exhausted')
      ? {
          state: now.state,
          ...(now.resetAt ? { resetAt: now.resetAt } : {}),
          ...(now.resetEstimated ? { resetEstimated: true } : {}),
          ...(measured ? { measuredAt: measured } : {}),
          windows,
        }
      : null;

  return {
    connection: row.id,
    account: row.account,
    workspaces: workspaces.filter((w) => w.agents.some((a) => a.id === row.id)).map((w) => w.slug),
    signedIn: auth !== null,
    email: auth?.email ?? null,
    plan: codexPlanName(plan),
    quota,
    lostAt: raw?.reason === 'login' && typeof raw.lostAt === 'string' ? raw.lostAt : null,
    login: codexLogin(row.account),
  };
}

export async function codexAccountsView(): Promise<{ accounts: CodexAccountView[] }> {
  const workspaces = await listWorkspaces(getDb());
  const rows = await codexRows();

  return { accounts: await Promise.all(rows.map((row) => accountView(row, workspaces))) };
}

async function workspaceOf(slug: string) {
  const w = (await listWorkspaces(getDb())).find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });

  return w;
}

const rowOf = async (account: string) => (await codexRows()).find((r) => r.account === account) ?? null;

// The account into the workspace, as `pnpm connections use-codex` does: it
// runs its tasks. Already there, nothing changes.
async function intoWorkspace(login: string, slug: string, account: string, codexHome: string): Promise<void> {
  const w = await workspaceOf(slug);
  const row = await rowOf(account);
  if (row && w.agents.some((a) => a.id === row.id)) return;

  await useCodexAgent(getDb(), login, slug, { account, codexHome });
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${slug} · Codex`, from: 'sin cuenta', to: `${account}, conectada` });
}

// One Codex account per workspace, like Claude's: another is taken out first.
async function refuseAnother(slug: string, account: string): Promise<void> {
  const w = await workspaceOf(slug);
  const current = w.agents.find((a) => a.integration === 'codex' && a.kind !== GATEWAY_KIND);
  if (current && current.account !== account)
    throw new SettingsError(`${w.name} ya tiene su cuenta de Codex (${current.account}): quítala antes de conectar otra`, { status: 409 });
}

// POST /workspaces/<slug>/codex/login: the link and the code, for the page to show.
export async function startWorkspaceCodexLogin(login: string, slug: string, body: Record<string, unknown>): Promise<CodexLoginState> {
  const account = typeof body.account === 'string' ? body.account.trim() : '';
  if (!ACCOUNT.test(account)) throw new SettingsError(BAD_ACCOUNT);
  requireProgram('codex');
  await refuseAnother(slug, account);

  const row = await rowOf(account);
  const codexHome = row ? row.codexHome : newAccountHome(account);
  const state = await startCodexLogin({
    command: config.codexCommand,
    account,
    home: accountHome(codexHome),
    onDone: async () => {
      await intoWorkspace(login, slug, account, codexHome);
      await loginBack('codex', account);
      // Its models, with the login it has now (#1019).
      await readModelsOnConnect('codex', account);
      notifyChange({ type: 'workspaces' });
    },
  }).catch((error: Error) => {
    throw new SettingsError(`No se pudo iniciar sesión en Codex: ${error.message}`, { status: 502 });
  });
  log.info(`ajustes: ${login} inicia sesión en la cuenta de Codex ${account} para ${slug}`);

  return state;
}

// GET /codex/<account>/login.
export function codexLoginState(account: string): CodexLoginState {
  const state = codexLogin(account);
  if (!state) throw new SettingsError(`No hay un inicio de sesión de ${account} en curso.`, { status: 404 });

  return state;
}

export function cancelWorkspaceCodexLogin(login: string, account: string): CodexLoginState {
  const state = cancelCodexLogin(account);
  if (!state) throw new SettingsError(`No hay un inicio de sesión de ${account} en curso.`, { status: 404 });
  log.info(`ajustes: ${login} canceló el inicio de sesión de la cuenta de Codex ${account}`);

  return state;
}

// POST /workspaces/<slug>/codex: an account another workspace already uses.
export async function useWorkspaceCodex(login: string, slug: string, body: Record<string, unknown>): Promise<{ accounts: CodexAccountView[] }> {
  const account = typeof body.account === 'string' ? body.account.trim() : '';
  const row = await rowOf(account);
  if (!row) throw new SettingsError(`No hay una cuenta de Codex ${account || '(sin nombre)'}.`, { status: 404 });
  requireProgram('codex');
  await refuseAnother(slug, account);

  await intoWorkspace(login, slug, account, row.codexHome);
  await readModelsOnConnect('codex', account);
  return codexAccountsView();
}

// POST /workspaces/<slug>/codex/remove: out of the workspace; its login stays
// in the installation, for another workspace or to come back.
export async function removeWorkspaceCodex(login: string, slug: string): Promise<{ accounts: CodexAccountView[] }> {
  const w = await workspaceOf(slug);
  const codex = w.agents.filter((a) => a.integration === 'codex' && a.kind !== GATEWAY_KIND);
  if (!codex.length) throw new SettingsError(`${w.name} no tiene una cuenta de Codex`, { status: 404 });

  for (const agent of codex) await setWorkspaceAgent(getDb(), slug, agent.id, false, login);
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${slug} · Codex`, from: codex.map((a) => a.account ?? a.name).join(', '), to: 'sin cuenta' });

  return codexAccountsView();
}

// POST /codex/<account>/quota: Actualizar and Volver a probar. What codex
// says goes to the registry as a run's would (#1007): with quota, the
// account takes tasks again.
export async function measureCodexAccount(login: string, account: string): Promise<{ accounts: CodexAccountView[] }> {
  const row = await rowOf(account);
  if (!row) throw new SettingsError(`No hay una cuenta de Codex ${account}.`, { status: 404 });
  requireProgram('codex');

  try {
    const read = await readCodexAccount({ command: config.codexCommand, account, codexHome: row.codexHome });
    if (read.limits) await recordCodexUsage(account, read.limits, 'codex-ajustes');
    else await loginBack('codex', account);
    await recordAgentModels('codex', account, read.models);
  } catch (error) {
    if (error instanceof CodexLoginMissingError)
      throw new SettingsError(`La cuenta de Codex ${account} no tiene sesión: inicia sesión otra vez.`, { status: 409 });
    throw new SettingsError(`No se pudo medir la cuenta de Codex ${account}: ${(error as Error).message}`, { status: 502 });
  }
  log.info(`ajustes: ${login} midió la cuota de la cuenta de Codex ${account}`);

  return codexAccountsView();
}
