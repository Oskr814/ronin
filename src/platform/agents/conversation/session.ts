import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadRepos } from '@platform/config/repos.js';
import { host } from '@platform/host/host.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { repoAccount } from '@platform/agents/repo-agent.js';

// Where an agent's session from an earlier run is (#841): the directory a
// conversation keeps for it, when the run went as an agent's user, or the
// account's own config, when it went as ronin's (a runner installed by
// hand). The agent keeps each one under projects/<the folder it ran in>/.
export async function sessionKept(id: string, dirs: { kept: string; account: string }): Promise<boolean> {
  for (const dir of [dirs.kept, dirs.account || join(homedir(), '.claude')]) {
    const projects = join(dir, 'projects');
    const folders = await readdir(projects).catch(() => [] as string[]);
    for (const folder of folders) if (await host().fs.exists(join(projects, folder, `${id}.jsonl`))) return true;
  }

  return false;
}

// The agent's session of a conversation kept by its number (a portal
// request's, P; a meeting's, R), between its runs, next to its checkout:
// root's, crossed by the agent's user to its config.
export const sessionHome = (kind: string, n: number) => join(activeRepo().worktreeBasePath, `${kind}-${n}.agent`);

// What a conversation's next run resumes (inside withActiveRepo): the one
// before's, while its session is still there; else null, and the run reads
// it all again. `dir`: where the run keeps the agent's config.
export async function resumable<T extends { session: string }>(kind: string, n: number, agent: T | undefined): Promise<{ kept: T | null; dir: string }> {
  const home = sessionHome(kind, n);
  await host().fs.mkdir(home, { recursive: true, mode: 0o711 });
  const dir = join(home, 'claude');
  const kept = agent && (await sessionKept(agent.session, { kept: dir, account: repoAccount().claudeConfigDir })) ? agent : null;

  return { kept, dir };
}

// The tick's: the session of a conversation that ended goes, in every repo.
// Returns the numbers it swept.
export async function sweepSessions(kind: string, ended: (n: number, repo: string) => Promise<boolean>): Promise<number[]> {
  const home = new RegExp(`^${kind}-(\\d+)\\.agent$`);
  const swept: number[] = [];
  for (const entry of await loadRepos()) {
    const base = await withActiveRepo(entry, async () => activeRepo().worktreeBasePath);
    const names = await readdir(base).catch(() => [] as string[]);
    for (const name of names) {
      const n = Number(home.exec(name)?.[1] ?? NaN);
      if (!Number.isInteger(n) || !(await ended(n, entry.productRepo))) continue;

      await host().fs.rm(join(base, name), { recursive: true, force: true });
      swept.push(n);
    }
  }

  return swept;
}
