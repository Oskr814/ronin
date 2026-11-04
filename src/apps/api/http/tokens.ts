import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import { DASHBOARD_TOKEN_PURPOSE } from '@platform/integrations/registry/store.js';
import { log } from '@platform/logger.js';
import { needsDeciderToken, resealDeciderTokens } from '@domains/portal/dev-decision.js';
import type { AuthConfig, GithubOAuth, TokenLedger } from './auth.js';
import { authLog } from './auth-log.js';

// The GitHub tokens the dashboard hands out at login. GitHub keeps ten per
// person for an OAuth App and, past ten, revokes the oldest — max_for_app in
// the person's security log — even one a browser or a deploy decision still
// uses. The cookie is the only other place a token lives, so a browser back
// without its cookie (cleared, an app's own browser on the phone) left its
// old one alive for good, and ten piled up. Kept here, sealed, the ones older
// than a session can last are revoked at the person's next login.

// The connection registry reads them too, to merge as the person.
const PURPOSE = DASHBOARD_TOKEN_PURPOSE;
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

export async function keepToken(db: Db, login: string, token: string, secret: string): Promise<void> {
  await db
    .insertInto('dashboard_tokens')
    .values({ token_hash: hashOf(token), login, token: seal(token, secret, PURPOSE) })
    .onConflict((oc) => oc.column('token_hash').doNothing())
    .execute();
}

// Theirs, handed out before `before`: no cookie of theirs is still valid.
// One sealed with another secret doesn't open, and is left out.
export async function staleTokens(db: Db, login: string, before: Date, secret: string): Promise<string[]> {
  const rows = await db
    .selectFrom('dashboard_tokens')
    .select('token')
    .where('login', '=', login)
    .where('created_at', '<', sql<Date>`${before.toISOString()}::timestamptz`)
    .execute();
  return rows.map((r) => unseal(r.token, secret, PURPOSE)).filter((t): t is string => t !== null);
}

export async function forgetToken(db: Db, token: string): Promise<void> {
  await db.deleteFrom('dashboard_tokens').where('token_hash', '=', hashOf(token)).execute();
}

export function dbLedger(config: AuthConfig, github: GithubOAuth, db: () => Db | null = getDb): TokenLedger {
  return {
    async issued(login, token) {
      const resealed = await resealDeciderTokens(login, token);
      if (resealed) authLog(`${login}: ${resealed} decisión(es) de despliegue pendiente(s) pasan al token nuevo`);
      const store = db();
      if (!store) return;
      await keepToken(store, login, token, config.sessionSecret);
      const before = new Date(Date.now() - config.sessionDays * 86_400_000);
      for (const stale of await staleTokens(store, login, before, config.sessionSecret)) {
        try {
          await github.revokeToken(stale, config);
          await forgetToken(store, stale);
          authLog(`${login}: revocado un token de hace más de ${config.sessionDays} días, que ya ninguna sesión usa`);
        } catch (error) {
          log.error(`tablero: no se pudo revocar un token viejo de ${login}`, error);
        }
      }
    },
    async revoked(token) {
      const store = db();
      if (store) await forgetToken(store, token);
    },
    needed: needsDeciderToken,
  };
}
