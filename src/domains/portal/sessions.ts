import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { loadRepos } from '@platform/config/repos.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { getRequest } from './requests.js';
import { ENDED } from './requests-rules.js';

// The agent's session that reads a request (#841), kept between its reads
// next to its checkout: root's, crossed by the agent's user to its config.
export const sessionHomeFor = (n: number) => join(activeRepo().worktreeBasePath, `portal-P-${n}.agent`);

const HOME = /^portal-P-(\d+)\.agent$/;

// The tick's: an ended request's session goes, and one of a request that's gone.
export async function sweepPortalSessions(): Promise<void> {
  for (const entry of await loadRepos()) {
    const base = await withActiveRepo(entry, async () => activeRepo().worktreeBasePath);
    const names = await readdir(base).catch(() => [] as string[]);
    for (const name of names) {
      const n = Number(HOME.exec(name)?.[1] ?? NaN);
      if (!Number.isInteger(n)) continue;

      const request = await getRequest(n);
      if (request && !ENDED.includes(request.status)) continue;

      await host().fs.rm(join(base, name), { recursive: true, force: true });
      log.info(`portal: se borró la sesión del agente del pedido P-${n}, que terminó`);
    }
  }
}
