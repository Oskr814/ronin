import { sql, type Kysely } from 'kysely';
import type { Database } from '@platform/db/schema.js';

// A person of ronin by their username, the login they enter with (#663):
// users.login, not their GitHub login (#617). Their GitHub account is the
// one they connect in «Mis cuentas» (my-accounts.ts), and from then what
// they did on GitHub (what the model imports) is theirs.

type Querier = Kysely<Database>;

const byLogin = (db: Querier, key: string) =>
  db
    .selectFrom('users')
    .select('id')
    .where(sql<string>`lower(login)`, '=', key)
    .executeTakeFirst();

// Their user, or a new one. Before #663 a person was found by a GitHub
// account with that login: the one the model already knows becomes theirs,
// if nobody in ronin has it yet. A new one gets no GitHub account made up.
export async function personOfLogin(db: Querier, login: string): Promise<string> {
  const key = login.trim().toLowerCase();
  const found = await byLogin(db, key);
  if (found) return found.id;
  const known = await db
    .selectFrom('identity_accounts')
    .innerJoin('users', 'users.id', 'identity_accounts.user_id')
    .select('users.id')
    .where('identity_accounts.integration', '=', 'github')
    .where('identity_accounts.site', '=', '')
    .where((eb) => eb.or([eb('identity_accounts.external_id', '=', key), eb('identity_accounts.login', '=', key)]))
    .where('users.login', 'is', null)
    .executeTakeFirst();
  try {
    if (known) {
      await db.updateTable('users').set({ login: key }).where('id', '=', known.id).execute();
      return known.id;
    }
    return (await db.insertInto('users').values({ name: login.trim(), login: key }).returning('id').executeTakeFirstOrThrow()).id;
  } catch (error) {
    // Someone else made them at the same time: theirs, then.
    const now = await byLogin(db, key);
    if (now) return now.id;
    throw error;
  }
}

// Their GitHub account, connected in «Mis cuentas»: the model's identity of
// that login is theirs from now on, unless it's another person of ronin's.
export async function linkGithub(db: Querier, userId: string, githubLogin: string): Promise<void> {
  const key = githubLogin.toLowerCase();
  const identity = await db
    .selectFrom('identity_accounts')
    .innerJoin('users', 'users.id', 'identity_accounts.user_id')
    .select(['identity_accounts.id', 'identity_accounts.user_id', 'users.login'])
    .where('identity_accounts.integration', '=', 'github')
    .where('identity_accounts.site', '=', '')
    .where((eb) => eb.or([eb('identity_accounts.external_id', '=', key), eb('identity_accounts.login', '=', key)]))
    .executeTakeFirst();
  if (!identity) {
    await db
      .insertInto('identity_accounts')
      .values({ user_id: userId, integration: 'github', site: '', external_id: key, login: key })
      .onConflict((oc) => oc.doNothing())
      .execute();
    return;
  }
  if (identity.user_id !== userId && !identity.login)
    await db.updateTable('identity_accounts').set({ user_id: userId }).where('id', '=', identity.id).execute();
}
