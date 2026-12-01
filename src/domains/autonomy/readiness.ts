import type { Db } from '@platform/db/db.js';
import { SCOPES, type Scope } from '@platform/agents/scope.js';
import { listRequests } from '@domains/portal/requests.js';
import type { PortalRequest } from '@domains/portal/types.js';
import { listLevels } from './levels.js';
import type { LevelRow, Readiness, Shadowed } from './types.js';
import { listOutcomes } from './outcomes.js';
import { readinessOf } from './view.js';

// How ready each scope of each app of these repos is to need less review
// (#739), from all its cases, not only a period's: what Métricas →
// Autonomía shows and what Ajustes → Workspaces → Autonomía sets the level
// next to. With the portal's requests, to name the cases.

export function shadowsOf(requests: PortalRequest[], repo: string): Shadowed[] {
  return requests.flatMap((r) =>
    r.repo === repo && r.shadow && SCOPES.includes(r.shadow.scope as Scope)
      ? [{ app: r.app, scope: r.shadow.scope as Scope, request: r.number, ...(r.shadow.agreed !== undefined ? { agreed: r.shadow.agreed } : {}) }]
      : [],
  );
}

export async function readinessByRepo(
  db: Db,
  repos: string[],
  requests?: PortalRequest[],
): Promise<{ levels: LevelRow[]; byRepo: Array<{ repo: string; readiness: Readiness[] }>; requests: PortalRequest[] }> {
  const [all, levels, list] = await Promise.all([listOutcomes(db, { repos }), listLevels(db, repos), requests ? Promise.resolve(requests) : listRequests()]);
  const byRepo = repos.map((repo) => ({
    repo,
    readiness: readinessOf(
      all.filter((o) => o.repo === repo),
      levels.filter((l) => l.repo === repo),
      shadowsOf(list, repo),
    ),
  }));

  return { levels, byRepo, requests: list };
}

// The titles of the requests these numbers name, to show next to a case.
export function titlesOf(requests: PortalRequest[], numbers: Iterable<number>): Record<string, string> {
  const wanted = new Set(numbers);

  return Object.fromEntries(requests.filter((r) => wanted.has(r.number)).map((r) => [String(r.number), r.title ?? '']));
}
