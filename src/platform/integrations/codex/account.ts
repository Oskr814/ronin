import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { accountHome, withCodexHome } from './home.js';
import { withAppServer } from './app-server.js';
import { codexEnv } from './process.js';
import { codexRateLimitsOf, type CodexRateLimits } from './quota.js';

// A Codex account as Ajustes shows it (#1019): who it is and its plan, from
// its login, and its windows asked to `codex app-server`
// (account/rateLimits/read), which spends no quota.

export interface CodexAccountInfo {
  email: string | null;
  // As codex says it: free, plus, pro, team…
  plan: string | null;
}

// Where a new account's login goes: next to the default's (CODEX_HOME,
// /codex/default in Docker), one folder per account; without CODEX_HOME,
// in ronin's data directory, never in the ~/.codex of whoever runs it.
export function newAccountHome(account: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.CODEX_HOME) return join(dirname(env.CODEX_HOME), account);

  return resolve(env.RONIN_DATA_DIR || '.', 'codex', account);
}

const PLANS: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
};

// «ChatGPT Plus»; a plan ronin doesn't know, as codex names it.
export const codexPlanName = (plan: string | null | undefined): string | null => (plan && plan !== 'unknown' ? `ChatGPT ${PLANS[plan] ?? plan}` : null);

// The claims of a JWT, without checking it: only to show them.
function claims(token: unknown): Record<string, any> {
  if (typeof token !== 'string') return {};

  try {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, any>;
  } catch {
    return {};
  }
}

// What the account's login says of it: null without one. Never throws.
export async function readCodexAuth(codexHome: string): Promise<CodexAccountInfo | null> {
  let auth: any;
  try {
    auth = JSON.parse(await readFile(join(accountHome(codexHome), 'auth.json'), 'utf8'));
  } catch {
    return null;
  }
  const id = claims(auth?.tokens?.id_token);
  const openai = id['https://api.openai.com/auth'] ?? {};
  const email = typeof id.email === 'string' ? id.email : null;
  const plan = typeof openai.chatgpt_plan_type === 'string' ? openai.chatgpt_plan_type : null;

  return { email, plan };
}

export interface ReadCodexAccount {
  command: string;
  account: string;
  codexHome: string;
  // Where app-server runs: nothing of a repo's around it.
  cwd?: string;
  timeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface CodexAccountRead {
  info: CodexAccountInfo;
  limits: CodexRateLimits | null;
}

// The account and its windows, asked to an app-server of its own that ends
// right after (app-server.ts), in a CODEX_HOME made for it with the
// account's login (a token it refreshes goes back to the account). Throws
// without a login.
export async function readCodexAccount(opts: ReadCodexAccount): Promise<CodexAccountRead> {
  const label = `codex ${opts.account}`;

  return withCodexHome({ account: opts.account, home: opts.codexHome, label, setup: { sandbox: 'read-only' } }, async (codexHome) => {
    const env = codexEnv(opts.baseEnv ?? process.env, { CODEX_HOME: codexHome }, true);

    return withAppServer({ command: opts.command, cwd: opts.cwd ?? tmpdir(), env, label, timeoutMs: opts.timeoutMs ?? 30_000 }, async (rpc) => {
      const read = await rpc.call('account/read', {});
      const account = read?.account;
      if (!account || account.type !== 'chatgpt') throw new Error('codex dice que la cuenta no tiene sesión');

      const rates = await rpc.call('account/rateLimits/read', { excludeResetCreditDetails: true });
      const limits = codexRateLimitsOf(rates?.rateLimitsByLimitId?.codex ?? rates?.rateLimits);
      const plan = typeof account.planType === 'string' ? account.planType : (limits?.plan ?? null);

      return { info: { email: typeof account.email === 'string' ? account.email : null, plan }, limits: limits && plan ? { ...limits, plan } : limits };
    });
  });
}
