import { sql } from 'kysely';
import { config } from '../config/config.js';
import { loginBack } from '../agents/agent-login.js';
import { getDb } from '../db/db.js';
import { claudeConnectionOf, openCredential, removeConnectionCredential, setConnectionCredential } from '../integrations/registry/credentials.js';
import { GATEWAY_KIND, type Gateway } from '../integrations/claude/gateway.js';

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

// The gateway an account runs through (#1302): its URL and its key, opened;
// null when the account is a subscription's, or there's no database.
export async function claudeGatewayOf(account: string): Promise<Gateway | null> {
  const gateway = await agentGatewayOf('claude', account);
  if (!gateway) return null;

  // Its levels name Claude's aliases: Avanzado is opus, Equilibrado sonnet, Rápido haiku.
  const levels = await getDb()
    .selectFrom('agent_levels')
    .select(['level', 'model'])
    .where('integration', '=', 'claude')
    .where('account', '=', account)
    .execute()
    .catch(() => []);
  // An alias of Claude's (sonnet, opus) names nothing on the gateway.
  const of = (level: string) => {
    const model = levels.find((l) => l.level === level)?.model;
    return model && !/^(opus|sonnet|haiku)$/.test(model) ? model : undefined;
  };

  return { ...gateway, aliases: { opus: of('advanced'), sonnet: of('balanced'), haiku: of('fast') } };
}

// The gateway an agent's account runs through (#1302): Claude's or Codex's.
export async function agentGatewayOf(integration: string, account: string): Promise<Gateway | null> {
  let row;
  try {
    row = await getDb()
      .selectFrom('connections')
      .select(['config', 'credential_sealed'])
      .where('integration', '=', integration)
      .where('credential_kind', '=', GATEWAY_KIND)
      .where(sql<string>`config->>'account'`, '=', account)
      .executeTakeFirst();
  } catch {
    return null;
  }
  const baseUrl = typeof row?.config?.baseUrl === 'string' ? row.config.baseUrl : null;
  if (!row || !baseUrl) return null;

  const key = await openCredential(row.credential_sealed ?? null, config.connectionsKey);

  return key ? { baseUrl, key } : null;
}
