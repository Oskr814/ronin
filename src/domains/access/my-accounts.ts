import { config } from '@platform/config/config.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import { getDb, type Db } from '@platform/db/db.js';
import { githubFetch } from '@platform/github/rest.js';
import { DomainError } from '@platform/errors.js';
import { PERSON_ACCOUNT_PURPOSE } from '@platform/integrations/registry/purpose.js';

// «Mis cuentas» (#617): each person connects their own account in the
// integrations (GitHub, for now) with a token of theirs, sealed in the base
// with RONIN_CONNECTIONS_KEY. With it ronin acts as them from the dashboard
// — approving, merging, commenting, reviewing —: the dashboard's login is
// ronin's own, and without it they can't do that on GitHub. The person is
// ronin's user (users), found by their dashboard login (identity_accounts,
// as the model's import keyed them: by GitHub login) and made the first
// time; the GitHub account they connect is theirs there too.

export { PERSON_ACCOUNT_PURPOSE };

export class MyAccountsError extends DomainError {}

export interface MyAccount {
  integration: 'github';
  login: string | null;
  scopes: string | null;
  expiresAt: string | null;
  connectedAt: string;
}

const needDb = (): Db => {
  const db = getDb();
  if (!db) throw new MyAccountsError('las cuentas conectadas viven en la base de datos: falta DATABASE_URL', { status: 409 });
  return db;
};

// ronin's user of a dashboard login, made if it isn't there (as the model's
// import makes them: the login is the GitHub account's id for now).
export async function userOfLogin(db: Db, login: string): Promise<string> {
  const lower = login.toLowerCase();
  const found = await db
    .selectFrom('identity_accounts')
    .select('user_id')
    .where('integration', '=', 'github')
    .where('site', '=', '')
    .where((eb) => eb.or([eb('external_id', '=', lower), eb('external_id', '=', login), eb('login', '=', login), eb('login', '=', lower)]))
    .executeTakeFirst();
  if (found) return found.user_id;

  return db.transaction().execute(async (trx) => {
    const { id } = await trx.insertInto('users').values({ name: login }).returning('id').executeTakeFirstOrThrow();
    await trx.insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: lower, login: lower }).execute();
    return id;
  });
}

// The person's GitHub tokens in memory for a minute: every dashboard
// request asks for it.
const held = new Map<string, { token: string | null; until: number }>();
const HOLD_MS = 60_000;

export function forgetHeld(login?: string): void {
  if (login) held.delete(login.toLowerCase());
  else held.clear();
}

// The person's own GitHub token, if they connected one; null if not (or
// without a base or a key to open it).
export async function connectedGithubToken(login: string, now = Date.now()): Promise<string | null> {
  const key = login.toLowerCase();
  const hit = held.get(key);
  if (hit && hit.until > now) return hit.token;
  const db = getDb();
  let token: string | null = null;
  if (db && config.connectionsKey) {
    const row = await db
      .selectFrom('person_accounts')
      .innerJoin('identity_accounts', 'identity_accounts.user_id', 'person_accounts.user_id')
      .select('person_accounts.token_sealed')
      .where('person_accounts.integration', '=', 'github')
      .where('identity_accounts.integration', '=', 'github')
      .where((eb) => eb.or([eb('identity_accounts.external_id', '=', key), eb('identity_accounts.login', '=', key)]))
      .executeTakeFirst();
    token = row ? unseal(row.token_sealed, config.connectionsKey, PERSON_ACCOUNT_PURPOSE) : null;
  }
  held.set(key, { token, until: now + HOLD_MS });
  return token;
}

export async function myAccounts(login: string): Promise<MyAccount[]> {
  const db = getDb();
  if (!db) return [];
  const userId = await userOfLogin(db, login);
  const rows = await db
    .selectFrom('person_accounts')
    .select(['integration', 'account_login', 'scopes', 'expires_at', 'created_at'])
    .where('user_id', '=', userId)
    .orderBy('integration')
    .execute();
  return rows.map((r) => ({
    integration: r.integration as 'github',
    login: r.account_login,
    scopes: r.scopes,
    expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
    connectedAt: r.created_at.toISOString(),
  }));
}

// What GitHub says of the token: whose it is, its scopes and when it expires.
export async function checkGithubToken(token: string): Promise<{ id: string; login: string; scopes: string | null; expiresAt: string | null }> {
  const response = await githubFetch('/user', { token }).catch((error: unknown) => {
    throw new MyAccountsError(`GitHub no respondió: ${(error as Error).message}`, { status: 502 });
  });
  if (response.status === 401) throw new MyAccountsError('GitHub no reconoce ese token', { status: 422 });
  if (!response.ok) throw new MyAccountsError(`GitHub respondió ${response.status}`, { status: 502 });
  const user = (await response.json()) as { id: number; login: string };
  const expires = response.headers.get('github-authentication-token-expiration');
  return {
    id: String(user.id),
    login: user.login,
    scopes: response.headers.get('x-oauth-scopes'),
    expiresAt: expires ? new Date(expires).toISOString() : null,
  };
}

// The person connects their GitHub account: the token has to answer GitHub,
// and be of an account nobody else connected.
export async function connectGithub(login: string, body: Record<string, unknown>): Promise<MyAccount[]> {
  const db = needDb();
  if (!config.connectionsKey) throw new MyAccountsError('falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar', { status: 409 });
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!token || token.length > 512 || /\s/.test(token)) throw new MyAccountsError('pega el token, sin espacios');
  const who = await checkGithubToken(token);
  const userId = await userOfLogin(db, login);
  const other = await db
    .selectFrom('person_accounts')
    .select('user_id')
    .where('integration', '=', 'github')
    .where('account_id', '=', who.id)
    .where('user_id', '!=', userId)
    .executeTakeFirst();
  if (other) throw new MyAccountsError(`la cuenta de GitHub ${who.login} ya la conectó otra persona: conecta una tuya`, { status: 422 });
  // Who they are on GitHub, for the model: when it isn't their dashboard login.
  const githubLogin = who.login.toLowerCase();
  if (githubLogin !== login.toLowerCase())
    await db
      .insertInto('identity_accounts')
      .values({ user_id: userId, integration: 'github', site: '', external_id: githubLogin, login: githubLogin })
      .onConflict((oc) => oc.doNothing())
      .execute();

  const row = {
    user_id: userId,
    integration: 'github',
    site: '',
    account_id: who.id,
    account_login: who.login,
    token_sealed: seal(token, config.connectionsKey, PERSON_ACCOUNT_PURPOSE),
    scopes: who.scopes,
    expires_at: who.expiresAt,
    checked_at: new Date().toISOString(),
  };
  await db
    .insertInto('person_accounts')
    .values(row)
    .onConflict((oc) => oc.constraint('person_accounts_one').doUpdateSet({ ...row, created_at: new Date().toISOString() } as never))
    .execute();
  forgetHeld(login);
  return myAccounts(login);
}

export async function disconnectGithub(login: string): Promise<MyAccount[]> {
  const db = needDb();
  const userId = await userOfLogin(db, login);
  await db.deleteFrom('person_accounts').where('user_id', '=', userId).where('integration', '=', 'github').execute();
  forgetHeld(login);
  return myAccounts(login);
}
