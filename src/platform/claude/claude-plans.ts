import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The plan each Claude account pays (#234), for Métricas → Suscripción: what
// ronin's runs would have cost on the API against what the plan costs. It
// comes from the account itself (#1050), as Codex's does: the login Claude
// Code keeps in the account's .credentials.json says its subscription
// (`subscriptionType`: pro, max, team…) and its tier (`rateLimitTier`, as
// default_claude_max_5x), which tells Max 5× from Max 20×. The file is only
// read: nothing is asked of Anthropic, and the token isn't touched.
//
// Team and Enterprise are paid apart: no price. An account whose file can't
// be read, or says what ronin doesn't know, is Desconocido, without a price.

export interface Plan {
  id: string;
  name: string;
  priceUsd: number | null;
}

export const PLANS: Plan[] = [
  { id: 'pro', name: 'Pro', priceUsd: 20 },
  { id: 'max5', name: 'Max 5×', priceUsd: 100 },
  { id: 'max20', name: 'Max 20×', priceUsd: 200 },
  // A Max whose tier ronin doesn't know.
  { id: 'max', name: 'Max', priceUsd: null },
  { id: 'team', name: 'Team', priceUsd: null },
  { id: 'enterprise', name: 'Enterprise', priceUsd: null },
  { id: 'unknown', name: 'Desconocido', priceUsd: null },
];

export type AccountPlan = Plan;

const planOf = (id: string): Plan => PLANS.find((p) => p.id === id)!;

export const UNKNOWN_PLAN = planOf('unknown');

// The plan the login says: its subscription and, for Max, its tier.
export function planFromLogin(login: { subscriptionType?: unknown; rateLimitTier?: unknown } | null | undefined): AccountPlan {
  const type = typeof login?.subscriptionType === 'string' ? login.subscriptionType.toLowerCase() : '';
  const tier = typeof login?.rateLimitTier === 'string' ? login.rateLimitTier.toLowerCase() : '';
  if (type === 'max') return planOf(/20x/.test(tier) ? 'max20' : /5x/.test(tier) ? 'max5' : 'max');
  if (type === 'pro' || type === 'team' || type === 'enterprise') return planOf(type);

  return UNKNOWN_PLAN;
}

// '' is Claude Code's default directory.
export const claudeConfigPath = (claudeConfigDir: string): string => claudeConfigDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

// The account's plan, from its login. Never throws: without one, Desconocido.
export async function readAccountPlan(claudeConfigDir: string): Promise<AccountPlan> {
  try {
    const file = JSON.parse(await readFile(join(claudeConfigPath(claudeConfigDir), '.credentials.json'), 'utf8')) as { claudeAiOauth?: unknown };

    return planFromLogin(file.claudeAiOauth as Parameters<typeof planFromLogin>[0]);
  } catch {
    return UNKNOWN_PLAN;
  }
}
