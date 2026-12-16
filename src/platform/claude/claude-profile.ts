import { getDb } from '../db/db.js';
import { log } from '../logger.js';
import { claudeAccountToken } from './claude-tokens.js';
import { planFromLogin, PLANS, type AccountPlan } from './claude-plans.js';

// The plan of a Claude account as Anthropic says it now (#1050). The runs go
// on the token of `claude setup-token`, and with it Claude Code doesn't know
// the plan; the login's .credentials.json does, but it's only renewed when
// the login is used, so it can be months old. What Claude Code itself asks
// when someone logs in is the account's profile (/api/oauth/profile): its
// organization's type (claude_max, claude_pro…) and its tier
// (default_claude_max_20x). ronin asks it with the account's token, which
// lasts a year: no login is refreshed, nothing races Claude Code. It's
// undocumented: when it fails, the plan is the one of .credentials.json.
//
// Asked with the models (domains/workspaces/agent-models-worker.ts): when
// the account is connected, when it gets a token, and with Actualizar. Kept
// in claude_account_profiles.

const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';
const TIMEOUT_MS = 10_000;

// claude_max → max, as Claude Code reads it.
const TYPES: Record<string, string> = { claude_max: 'max', claude_pro: 'pro', claude_team: 'team', claude_enterprise: 'enterprise' };

// The plan a profile says; Desconocido if it says nothing ronin knows.
export function planFromProfile(profile: unknown): AccountPlan {
  const org = (profile as { organization?: { organization_type?: unknown; rate_limit_tier?: unknown } } | null)?.organization;
  const type = typeof org?.organization_type === 'string' ? (TYPES[org.organization_type] ?? '') : '';

  return planFromLogin({ subscriptionType: type, rateLimitTier: org?.rate_limit_tier });
}

// The account's profile, asked with its token. Throws when it doesn't answer.
export async function fetchProfilePlan(token: string, fetchImpl: typeof fetch = fetch): Promise<AccountPlan> {
  const res = await fetchImpl(PROFILE_URL, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`el perfil de la cuenta respondió ${res.status}`);

  return planFromProfile(await res.json());
}

export async function recordProfilePlan(account: string, plan: AccountPlan, at = new Date()): Promise<void> {
  const values = { plan: plan.id, read_at: at.toISOString() };

  await getDb()
    .insertInto('claude_account_profiles')
    .values({ account, ...values })
    .onConflict((oc) => oc.column('account').doUpdateSet(values))
    .execute();
}

// What was read of each account, by name.
export async function profilePlans(): Promise<Map<string, AccountPlan>> {
  const rows = await getDb().selectFrom('claude_account_profiles').select(['account', 'plan']).execute();

  return new Map(
    rows.flatMap((r) => {
      const plan = PLANS.find((p) => p.id === r.plan);

      return plan ? [[r.account, plan] as const] : [];
    }),
  );
}

// Asks the account's plan and keeps it. Never throws: without a token, or
// when Anthropic doesn't answer, what was read before stays.
export async function readProfilePlan(account: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    const token = await claudeAccountToken(account);
    if (!token) return;

    const plan = await fetchProfilePlan(token, fetchImpl);
    if (plan.id === 'unknown') return log.info(`plan ${account}: el perfil no dice un plan conocido`);

    await recordProfilePlan(account, plan);
    log.info(`plan ${account}: ${plan.name}`);
  } catch (error) {
    log.error(`plan ${account}: no se pudo leer del perfil de la cuenta`, error);
  }
}
