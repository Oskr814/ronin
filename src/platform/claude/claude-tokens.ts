import { config } from '../config/config.js';
import { loginBack } from '../agents/agent-login.js';
import { getDb } from '../db/db.js';
import { claudeConnectionOf, openCredential, removeConnectionCredential, setConnectionCredential } from '../integrations/registry/credentials.js';

// The token each Claude account runs with: the one `claude setup-token` gives
// (a long-lived OAuth token), pasted in Ajustes. A run as an agent's user
// gets it in CLAUDE_CODE_OAUTH_TOKEN, with a Claude config of its own
// (integrations/claude/process.ts): the account's directory is never lent
// to it. Only ronin opens it: the dashboard shows whether there's one,
// never its value.
//
// It's the credential of the account's connection, sealed under
// RONIN_CONNECTIONS_KEY (#501, registry/credentials.ts); the ones
// claude_account_tokens kept before move there once (migrateCredentials).
export const CLAUDE_TOKEN_PURPOSE = 'claude-account-token';
const MAX_LENGTH = 1_000;

// What `claude setup-token` prints, as pasted: the terminal wraps it to its
// width, so the paste brings line breaks in the middle, and spaces around.
// The token has none of its own.
export function normalizeClaudeToken(pasted: unknown): unknown {
  return typeof pasted === 'string' ? pasted.replace(/\s+/g, '') : pasted;
}

export function validClaudeToken(token: unknown): token is string {
  return typeof token === 'string' && token.startsWith('sk-ant-oat') && token.length <= MAX_LENGTH && !/\s/.test(token);
}

// The account's token, opened; null without one, or one sealed with
// another key.
export async function claudeAccountToken(account: string): Promise<string | null> {
  return openCredential((await claudeConnectionOf(getDb(), account))?.credential_sealed ?? null, config.connectionsKey);
}

export async function setClaudeAccountToken(account: string, token: string, by: string): Promise<void> {
  const db = getDb();
  const connection = await claudeConnectionOf(db, account);
  if (!connection) throw new Error(`${account} todavía no tiene su conexión: ronin la arma al arrancar`);

  await setConnectionCredential(db, connection.id, token, config.connectionsKey, by);
  // A new token is its login back (#921): what waited on it goes on now.
  await loginBack('claude', account);
}

// Out of the connection, and out of where it lived before, so it isn't
// moved back in.
export async function removeClaudeAccountToken(account: string, by = 'tablero'): Promise<void> {
  const db = getDb();
  await db.deleteFrom('claude_account_tokens').where('account', '=', account).execute();
  const connection = await claudeConnectionOf(db, account);
  if (connection) await removeConnectionCredential(db, connection.id, by);
}
