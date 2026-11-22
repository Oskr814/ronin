import { join } from 'node:path';
import { config } from '../config/config.js';
import { onStore } from '../store/backend.js';
import { readJson, withJson } from '../fs/atomic-json.js';
import { seal, unseal } from '../crypto/sealed.js';
import { claudeConnectionOf, openCredential, removeConnectionCredential, setConnectionCredential } from '../integrations/registry/credentials.js';

// The token each Claude account runs with: the one `claude setup-token` gives
// (a long-lived OAuth token), pasted in Ajustes. A run as an agent's user
// gets it in CLAUDE_CODE_OAUTH_TOKEN, with a Claude config of its own
// (integrations/claude/process.ts): the account's directory is never lent
// to it. Only ronin opens it: the dashboard shows whether there's one,
// never its value.
//
// With DATABASE_URL, it's the credential of the account's connection, sealed
// under RONIN_CONNECTIONS_KEY (#501, registry/credentials.ts); the ones
// claude_account_tokens kept before move there once (migrateCredentials).
// Without a database, in <SETTINGS_DATA_DIR>/claude-tokens.json, sealed with
// the dashboard's session secret, readable only by ronin.
export const CLAUDE_TOKEN_PURPOSE = 'claude-account-token';
const PURPOSE = CLAUDE_TOKEN_PURPOSE;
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

// Without a database: the file, sealed with the dashboard's secret.
async function fileToken(account: string): Promise<string | null> {
  const sealed = (await readJson<TokenFile>(tokensPath(), () => ({})))[account]?.token ?? null;
  return sealed && secret() ? unseal(sealed, secret(), PURPOSE) : null;
}

// The account's token, opened; null without one, or one sealed with
// another key.
export async function claudeAccountToken(account: string): Promise<string | null> {
  return onStore({
    db: async (db) => openCredential((await claudeConnectionOf(db, account))?.credential_sealed ?? null, config.connectionsKey),
    files: () => fileToken(account),
  });
}

export async function setClaudeAccountToken(account: string, token: string, by: string, now = new Date()): Promise<void> {
  await onStore({
    db: async (db) => {
      const connection = await claudeConnectionOf(db, account);
      if (!connection) throw new Error(`${account} todavía no tiene su conexión: ronin la arma al importar el modelo, en un minuto`);
      await setConnectionCredential(db, connection.id, token, config.connectionsKey, by);
    },
    files: () => {
      if (!secret()) throw new Error('falta DASHBOARD_SESSION_SECRET para guardar el token');
      const sealed = seal(token, secret(), PURPOSE);
      return withJson<TokenFile, void>(
        tokensPath(),
        () => ({}),
        (file) => {
          file[account] = { token: sealed, updatedBy: by, updatedAt: now.toISOString() };
        },
      );
    },
  });
}

// Out of the connection, and out of where it lived before, so it isn't
// moved back in.
export async function removeClaudeAccountToken(account: string, by = 'tablero'): Promise<void> {
  await onStore({
    db: async (db) => {
      await db.deleteFrom('claude_account_tokens').where('account', '=', account).execute();
      const connection = await claudeConnectionOf(db, account);
      if (connection) await removeConnectionCredential(db, connection.id, by);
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
