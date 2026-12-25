import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { adminsOnly, body, onError, onlyJson } from '@platform/http/middleware.js';
import { isVersion } from '@platform/version/releases.js';
import { askUpdate, cancelUpdate, readUpdates } from '@platform/version/updates.js';
import { checkReleases, versionView } from '@platform/version/watch.js';
import type { DashboardEnv } from '@domains/access/types.js';

// The version that runs and the newer ones (#1357), under /api/version:
//   GET  /api/version          what's known, and whether the person was told
//   POST /api/version/check    asks GitHub now
//   POST /api/version/seen     { version }: the person was told of it
//   POST /api/version/update   { version }: goes to it, where it's turned on (scripts/updates.sh)
//   POST /api/version/cancel   while it downloads

// What updates it by hand, on its machine.
const COMMAND = { personal: 'scripts/local.sh update', team: 'scripts/deploy.sh --version latest' } as const;

async function view(login: string) {
  const row = await getDb().selectFrom('seen_versions').select('version').where('login', '=', login).executeTakeFirst();

  const { oneClick, update } = readUpdates(config.updatesDir);

  return { ...versionView(config.version), oneClick, update, seen: row?.version ?? null, command: COMMAND[config.mode], server: config.mode === 'team' };
}

const versionBody = z.object({ version: z.string({ error: 'Falta la versión.' }).refine(isVersion, 'Eso no es una versión.') });

export function versionRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .use('*', adminsOnly('solo los administradores ven la versión instalada'))
    .get('/', async (c) => c.json(await view(c.env.session.login), 200))
    .post('/check', onlyJson, async (c) => {
      await checkReleases();

      return c.json(await view(c.env.session.login), 200);
    })
    .post('/seen', onlyJson, body(versionBody), async (c) => {
      const { login } = c.env.session;
      const { version } = c.req.valid('json');
      await getDb()
        .insertInto('seen_versions')
        .values({ login, version })
        .onConflict((oc) => oc.column('login').doUpdateSet({ version }))
        .execute();

      return c.json(await view(login), 200);
    })
    .post('/update', onlyJson, body(versionBody), async (c) => {
      const { login } = c.env.session;
      const { version } = c.req.valid('json');
      if (!versionView(config.version).pending.some((r) => r.version === version)) return c.json({ error: 'Esa versión no está entre las pendientes.' }, 409);

      const refused = askUpdate(config.updatesDir, version, login);
      if (refused) return c.json({ error: refused }, 409);

      return c.json(await view(login), 200);
    })
    .post('/cancel', onlyJson, async (c) => {
      cancelUpdate(config.updatesDir);

      return c.json(await view(c.env.session.login), 200);
    });
}
