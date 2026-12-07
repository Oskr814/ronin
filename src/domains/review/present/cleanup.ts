import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';

// What the walk left on disk before the light presentation (#898, part 3):
// each PR's checkout (present-pr-<n>) and its agent's session
// (present-pr-<n>.agent). The companion presents from the PR's workshop
// now; the tick clears what's left.
const LEFT = /^present-(pr|answer)-\d+(\.agent|-out)?$/;

export async function sweepOldPresentations(): Promise<void> {
  for (const entry of await loadRepos()) {
    const base = await withActiveRepo(entry, async () => activeRepo().worktreeBasePath);
    for (const name of await readdir(base).catch(() => [] as string[])) {
      if (!LEFT.test(name)) continue;

      await host().fs.rm(join(base, name), { recursive: true, force: true });
      log.info(`presentación: se borró ${name}, del recorrido de antes`);
    }
  }
}
