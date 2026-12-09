import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { loadRepos } from '@platform/config/repos.js';
import { host } from '@platform/host/host.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { repoAgent } from '@platform/agents/repo-agent.js';

// Where an agent's session from an earlier run is (#841): the directory a
// conversation keeps for it, or the account's own; the repo's agent knows
// where it keeps them (#921).
export function sessionKept(id: string, dir: string): Promise<boolean> {
  return repoAgent().sessionKept(id, dir);
}

// The directory a conversation keeps its agent's sessions in, inside its
// home: one per agent (`claude/`, `codex/`), so a session is only resumed by
// the agent that made it.
export const agentDirOf = (home: string): string => join(home, repoAgent().kind);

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
  const dir = agentDirOf(home);
  const kept = agent && (await sessionKept(agent.session, dir)) ? agent : null;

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
