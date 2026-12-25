import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { onError, repoParam } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { visibleRepos } from '@domains/access/visible.js';
import { repoTree, wholeFile } from '../files.js';

const NO_REPO = { error: 'Ese repositorio no está en el tablero' };
const sha = z.string().regex(/^[0-9a-f]{40}$/, 'falta el commit');

// A repository's files at a commit (#1146), read only: whoever sees the
// repository in the dashboard can read any of them, in a pull request or not.
export function repoFilesRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/repos/:owner/:name/files', zValidator('query', z.object({ sha })), async (c) => {
      const entry = (await visibleRepos(c.env.access)).find((r) => r.productRepo === repoParam(c));
      if (!entry) return c.json(NO_REPO, 404);

      const { files, more } = await repoTree(entry, c.req.valid('query').sha);

      return c.json({ paths: files.map((f) => f.path), more }, 200);
    })
    .get('/repos/:owner/:name/files/content', zValidator('query', z.object({ sha, path: z.string().min(1).max(4096) })), async (c) => {
      const entry = (await visibleRepos(c.env.access)).find((r) => r.productRepo === repoParam(c));
      if (!entry) return c.json(NO_REPO, 404);

      const { sha: at, path } = c.req.valid('query');

      return c.json(await wholeFile(entry, at, path), 200);
    });
}
