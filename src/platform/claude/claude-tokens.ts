import { join } from 'node:path';
import { config } from '../config/config.js';
import { onStore } from '../store/backend.js';
import { readJson, withJson } from '../fs/atomic-json.js';
import { seal, unseal } from '../crypto/sealed.js';

// The token each Claude account runs with: the one `claude setup-token` gives
// (a long-lived OAuth token), pasted in Ajustes → Cuentas de Claude. A run as
// an agent's user gets it in CLAUDE_CODE_OAUTH_TOKEN, with a Claude config of
// its own (integrations/claude/process.ts): the account's directory is
// never lent to it.
//
// Sealed at rest with the dashboard's session secret, under its own purpose,
// as the other secrets ronin keeps (crypto/sealed.ts). By account name
// (claude-usage.ts's accountName), as the plans. Only ronin opens it: the
// dashboard shows whether there's one, never its value.
//
// With DATABASE_URL, in claude_account_tokens; else in
// <SETTINGS_DATA_DIR>/claude-tokens.json, readable only by ronin.

const PURPOSE = 'claude-account-token';
const MAX_LENGTH = 1_000;

interface StoredToken {
  token: string;
  updatedBy: string;
  updatedAt: string;
}

type TokenFile = Record<string, StoredToken>;

const tokensPath = () => join(config.settings.dataDir, 'claude-tokens.json');
const secret = () => config.dashboard.sessionSecret;

// What `claude setup-token` prints, as pasted: the terminal wraps it to its
// width, so the paste brings line breaks in the middle, and spaces around.
// The token has none of its own.
export function normalizeClaudeToken(pasted: unknown): unknown {
  return typeof pasted === 'string' ? pasted.replace(/\s+/g, '') : pasted;
}

export function validClaudeToken(token: unknown): token is string {
  return typeof token === 'string' && token.startsWith('sk-ant-oat') && token.length <= MAX_LENGTH && !/\s/.test(token);
}

async function sealedToken(account: string): Promise<string | null> {
  return onStore({
    db: async (db) => (await db.selectFrom('claude_account_tokens').select('token').where('account', '=', account).executeTakeFirst())?.token ?? null,
    files: async () => (await readJson<TokenFile>(tokensPath(), () => ({})))[account]?.token ?? null,
  });
}

// The account's token, opened; null without one, or one sealed with
// another secret.
export async function claudeAccountToken(account: string): Promise<string | null> {
  const sealed = await sealedToken(account);
  return sealed && secret() ? unseal(sealed, secret(), PURPOSE) : null;
}

export async function setClaudeAccountToken(account: string, token: string, by: string, now = new Date()): Promise<void> {
  if (!secret()) throw new Error('falta DASHBOARD_SESSION_SECRET para guardar el token');
  const sealed = seal(token, secret(), PURPOSE);
  const updatedAt = now.toISOString();
  await onStore({
    db: async (db) => {
      const row = { token: sealed, updated_by: by, updated_at: updatedAt };
      await db
        .insertInto('claude_account_tokens')
        .values({ account, ...row })
        .onConflict((oc) => oc.column('account').doUpdateSet(row))
        .execute();
    },
    files: () =>
      withJson<TokenFile, void>(
        tokensPath(),
        () => ({}),
        (file) => {
          file[account] = { token: sealed, updatedBy: by, updatedAt };
        },
      ),
  });
}

export async function removeClaudeAccountToken(account: string): Promise<void> {
  await onStore({
    db: async (db) => {
      await db.deleteFrom('claude_account_tokens').where('account', '=', account).execute();
    },
    files: () =>
      withJson<TokenFile, void>(
        tokensPath(),
        () => ({}),
        (file) => {
          delete file[account];
        },
      ),
  });
}
