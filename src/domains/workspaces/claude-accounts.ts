import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { accountName, listUsage, type AccountUsage } from '@platform/claude/claude-usage.js';
import { listQuotas } from '@platform/quotas/quotas.js';
import { claudeQuotaKey, type ClaudeQuota } from '@platform/integrations/claude/quota.js';
import { accountPlan, PLANS, planOf, PRICE_MAX_USD, validPrice, type AccountPlan } from '@platform/claude/claude-plans.js';
import { readSettings, updateSettings } from '@platform/config/settings-store.js';
import { claudeAccountToken, normalizeClaudeToken, removeClaudeAccountToken, setClaudeAccountToken, validClaudeToken } from '@platform/claude/claude-tokens.js';
import { SettingsError, record } from './settings.js';
import { launchModelsRead } from './agent-models.js';

// Ajustes → Workspaces, the Claude accounts (#234, stage 1), admins only:
//   GET  /api/settings/accounts            each account, with its repos, its plan and its usage now
//   POST /api/settings/accounts/<cuenta>   { plan?, priceUsd? }: plan null goes back to the default (Max 5×)
//   POST /api/settings/accounts/<cuenta>/token          { token }: the one `claude setup-token` gives
//   POST /api/settings/accounts/<cuenta>/token/remove   takes it out
//   POST /api/settings/accounts/<cuenta>/quota/probe    asks its quota again (#906)
//
// The accounts are the claudeConfigDir of each repo in repos.json, plus any
// with usage on record (an account a repo stopped using still has its
// history). The plan is saved with the rest of Ajustes (platform/config/settings-store.ts);
// the token, sealed, apart (platform/claude/claude-tokens.ts), and only
// whether there is one goes back to the browser.

export interface AccountView {
  account: string;
  // '' when the repos use Claude Code's default (~/.claude).
  claudeConfigDir: string;
  repos: string[];
  plan: AccountPlan;
  usage: Pick<AccountUsage, 'measuredAt' | 'fiveHour' | 'sevenDay' | 'limitHitAt' | 'probe'> | null;
  // Its state in the quota registry (#508): out until when, and which window.
  quota: Pick<ClaudeQuota, 'state' | 'resetAt' | 'resetEstimated' | 'window'> | null;
  // Whether it has a token the runs as an agent's user can go on.
  tokenSet: boolean;
}

const money = (usd: number | null) => (usd === null ? 'sin precio' : `$${usd}`);

async function connectedDirs(): Promise<string[]> {
  const db = getDb();

  const rows = await db.selectFrom('connections').select('config').where('integration', '=', 'claude').where('disabled_at', 'is', null).execute();
  return rows
    .map((r) => (r.config as { claudeConfigDir?: unknown } | null)?.claudeConfigDir)
    .filter((dir): dir is string => typeof dir === 'string' && dir !== '');
}

export async function accountsView(entries: RepoEntry[], given?: AccountUsage[]): Promise<{ plans: typeof PLANS; cuentas: AccountView[] }> {
  const usage = given ?? (await listUsage());
  const quotas = new Map((await listQuotas()).map((q) => [q.resource, q as ClaudeQuota]));
  const file = await readSettings();
  const byAccount = new Map<string, AccountView>();
  const add = (claudeConfigDir: string) => {
    const account = accountName(claudeConfigDir);
    let view = byAccount.get(account);
    if (!view) {
      view = { account, claudeConfigDir, repos: [], plan: accountPlan(file, account), usage: null, quota: null, tokenSet: false };
      byAccount.set(account, view);
    }
    return view;
  };
  for (const entry of entries) {
    const view = add(entry.claudeConfigDir ?? '');
    view.repos.push(entry.productRepo);
  }
  // The workspaces' accounts too (#713): one connected to a workspace still
  // without repos has its card, and its token.
  for (const claudeConfigDir of await connectedDirs()) add(claudeConfigDir);
  for (const u of usage) {
    const { measuredAt, fiveHour, sevenDay, limitHitAt, probe } = u;
    const view = add(u.claudeConfigDir);
    view.usage = {
      measuredAt,
      ...(fiveHour ? { fiveHour } : {}),
      ...(sevenDay ? { sevenDay } : {}),
      ...(limitHitAt ? { limitHitAt } : {}),
      ...(probe ? { probe } : {}),
    };
    const quota = quotas.get(claudeQuotaKey(u.account));
    if (!quota) continue;

    const { state, resetAt, resetEstimated, window } = quota;
    view.quota = { state, ...(resetAt ? { resetAt } : {}), ...(resetEstimated ? { resetEstimated } : {}), ...(window ? { window } : {}) };
  }
  for (const view of byAccount.values()) view.tokenSet = (await claudeAccountToken(view.account)) !== null;
  // The ones repos use first, then the rest; each by name.
  const accounts = [...byAccount.values()].sort((a, b) => Number(!a.repos.length) - Number(!b.repos.length) || a.account.localeCompare(b.account));
  return { plans: PLANS, cuentas: accounts };
}

// POST /api/settings/accounts/<cuenta>. Changing the plan takes its list
// price, unless a price comes with it; a plan without one keeps the price
// there was.
export async function setAccountPlan(login: string, account: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const before = (await accountsView(entries)).cuentas.find((c) => c.account === account);
  if (!before) throw new SettingsError('Esa cuenta de Claude no es la de ningún repositorio ni tiene uso registrado.', { status: 404 });
  if (body.plan !== undefined && body.plan !== null && !planOf(String(body.plan)))
    throw new SettingsError(`El plan tiene que ser uno de: ${PLANS.map((p) => p.name).join(', ')}.`);
  if (body.priceUsd !== undefined && body.priceUsd !== null && !validPrice(body.priceUsd))
    throw new SettingsError(`El precio tiene que ser un número entre 0 y ${PRICE_MAX_USD}.`);
  if (body.plan === undefined && body.priceUsd === undefined) throw new SettingsError('Falta el plan o el precio.');

  await updateSettings(login, (file) => {
    const accounts = { ...(file.accounts ?? {}) };
    if (body.plan === null) delete accounts[account];
    else {
      const plan = planOf(body.plan === undefined ? before.plan.plan : String(body.plan))!;
      const price =
        typeof body.priceUsd === 'number'
          ? body.priceUsd
          : body.priceUsd === null || (body.plan !== undefined && plan.priceUsd !== null)
            ? plan.priceUsd
            : before.plan.priceUsd;
      accounts[account] = { plan: plan.id, ...(price !== null && price !== plan.priceUsd ? { priceUsd: price } : {}) };
    }
    file.values ??= {};
    file.accounts = accounts;
  });

  const after = (await accountsView(entries)).cuentas.find((c) => c.account === account)!;
  const shown = (p: AccountPlan) => `${p.name}${p.source === 'defecto' ? ' (por defecto)' : ''}`;
  if (before.plan.plan !== after.plan.plan || before.plan.source !== after.plan.source)
    await record({ login, what: `Cuentas de Claude · ${account} · plan`, from: shown(before.plan), to: shown(after.plan) });
  if (before.plan.priceUsd !== after.plan.priceUsd)
    await record({ login, what: `Cuentas de Claude · ${account} · precio al mes`, from: money(before.plan.priceUsd), to: money(after.plan.priceUsd) });
  if (before.plan.plan !== after.plan.plan || before.plan.priceUsd !== after.plan.priceUsd)
    log.info(`ajustes: ${login} puso la cuenta ${account} en ${after.plan.name} (${money(after.plan.priceUsd)})`);
  return { cuenta: after };
}

// POST /api/settings/accounts/<cuenta>/token. The value is never
// written anywhere but its store, sealed: not in the record, nor in the log.
export async function setAccountToken(login: string, account: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<{ cuenta: AccountView }> {
  const before = (await accountsView(entries)).cuentas.find((c) => c.account === account);
  if (!before) throw new SettingsError('Esa cuenta de Claude no es la de ningún repositorio ni tiene uso registrado.', { status: 404 });
  const token = normalizeClaudeToken(body.token);
  if (!validClaudeToken(token)) throw new SettingsError('Ese no es un token de Claude: pega el que empieza con sk-ant-oat, el que da claude setup-token.');
  // Without its connection yet, or without RONIN_CONNECTIONS_KEY: said as it is.
  await setClaudeAccountToken(account, token, login).catch((error: unknown) => {
    throw new SettingsError((error as Error).message, { status: 409 });
  });
  await record({
    login,
    what: `Cuentas de Claude · ${account} · token`,
    from: before.tokenSet ? 'conectada' : 'sin token',
    to: before.tokenSet ? 'otro token' : 'conectada',
  });
  log.info(`ajustes: ${login} ${before.tokenSet ? 'cambió el token de' : 'conectó'} la cuenta ${account}`);
  // Its models, with the token it runs on now (#1019).
  launchModelsRead({ integration: 'claude', account, dir: before.claudeConfigDir });
  return { cuenta: (await accountsView(entries)).cuentas.find((c) => c.account === account)! };
}

// POST /api/settings/accounts/<cuenta>/token/remove: its runs as an agent's
// user stop until it has one again.
export async function removeAccountToken(login: string, account: string, entries: RepoEntry[]): Promise<{ cuenta: AccountView }> {
  const before = (await accountsView(entries)).cuentas.find((c) => c.account === account);
  if (!before) throw new SettingsError('Esa cuenta de Claude no es la de ningún repositorio ni tiene uso registrado.', { status: 404 });
  await removeClaudeAccountToken(account, login);
  if (before.tokenSet) {
    await record({ login, what: `Cuentas de Claude · ${account} · token`, from: 'conectada', to: 'sin token' });
    log.info(`ajustes: ${login} quitó el token de la cuenta ${account}`);
  }
  return { cuenta: (await accountsView(entries)).cuentas.find((c) => c.account === account)! };
}

// POST /api/settings/accounts/<cuenta>/quota/probe: the smallest run on the
// account, which measures it again (#906). In the runner, as its runs; the
// page waits for `usage.probe` to come after `askedAt`.
export async function probeAccountQuota(login: string, account: string, entries: RepoEntry[], now = new Date()): Promise<{ askedAt: string }> {
  const view = (await accountsView(entries)).cuentas.find((c) => c.account === account);
  if (!view) throw new SettingsError('Esa cuenta de Claude no es la de ningún repositorio ni tiene uso registrado.', { status: 404 });

  launchWorker('domains/workspaces/quota-probe-worker', { account, claudeConfigDir: view.claudeConfigDir });
  log.info(`ajustes: ${login} pidió volver a probar la cuota de la cuenta ${account}`);

  return { askedAt: now.toISOString() };
}
