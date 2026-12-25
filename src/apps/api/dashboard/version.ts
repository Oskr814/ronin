import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { adminsOnly, body, onError, onlyJson } from '@platform/http/middleware.js';
import { isVersion } from '@platform/version/releases.js';
import { checkReleases, versionView } from '@platform/version/watch.js';
import type { DashboardEnv } from '@domains/access/types.js';

// The version that runs and the newer ones (#1357), under /api/version:
//   GET  /api/version          what's known, and whether the person was told
//   POST /api/version/check    asks GitHub now
//   POST /api/version/seen     { version }: the person was told of it

// What updates it by hand, on its machine.
const COMMAND = { personal: 'scripts/local.sh update', team: 'scripts/deploy.sh --version latest' } as const;

async function view(login: string) {
  const row = await getDb().selectFrom('seen_versions').select('version').where('login', '=', login).executeTakeFirst();

  return { ...versionView(config.version), seen: row?.version ?? null, command: COMMAND[config.mode], server: config.mode === 'team' };
}

const seenBody = z.object({ version: z.string({ error: 'Falta la versión.' }).refine(isVersion, 'Eso no es una versión.') });

export function versionRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .use('*', adminsOnly('solo los administradores ven la versión instalada'))
    .get('/', async (c) => c.json(await view(c.env.session.login), 200))
    .post('/check', onlyJson, async (c) => {
      await checkReleases();

      return c.json(await view(c.env.session.login), 200);
    })
    .post('/seen', onlyJson, body(seenBody), async (c) => {
      const { login } = c.env.session;
      const { version } = c.req.valid('json');
      await getDb()
        .insertInto('seen_versions')
        .values({ login, version })
        .onConflict((oc) => oc.column('login').doUpdateSet({ version }))
        .execute();

      return c.json(await view(login), 200);
    });
}
