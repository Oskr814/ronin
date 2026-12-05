import type { Db } from '@platform/db/db.js';
import { SCOPES, type Scope } from '@platform/agents/scope.js';
import { listRequestRecords } from '@domains/model/requests/read.js';
import type { RequestRecord } from '@domains/model/requests/types.js';
import { listLevels } from './levels.js';
import type { LevelRow, Readiness, Shadowed } from './types.js';
import { listOutcomes } from './outcomes.js';
import { changeShadows } from './changes.js';
import { readinessOf } from './view.js';

// How ready each scope of each app of these repos is to need less review
// (#739), from all its cases, not only a period's: what Métricas →
// Autonomía shows and what Ajustes → Workspaces → Autonomía sets the level
// next to. With the portal's requests as the model keeps them (#839), to name the cases,
// and the shadow cases of the works' changes.

export function shadowsOf(requests: RequestRecord[], repo: string): Shadowed[] {
  return requests.flatMap((r) =>
    r.repo === repo && r.shadow && SCOPES.includes(r.shadow.scope as Scope)
      ? [{ app: r.app, scope: r.shadow.scope as Scope, request: r.number, ...(r.shadow.agreed !== undefined ? { agreed: r.shadow.agreed } : {}) }]
      : [],
  );
}

export async function readinessByRepo(
  db: Db,
  repos: string[],
  requests?: RequestRecord[],
): Promise<{ levels: LevelRow[]; byRepo: Array<{ repo: string; readiness: Readiness[] }>; requests: RequestRecord[] }> {
  const [all, levels, list, changes] = await Promise.all([
    listOutcomes(db, { repos }),
    listLevels(db, repos),
    requests ? Promise.resolve(requests) : listRequestRecords(repos, db),
    changeShadows(db, repos),
  ]);
  const byRepo = repos.map((repo) => ({
    repo,
    readiness: readinessOf(
      all.filter((o) => o.repo === repo),
      levels.filter((l) => l.repo === repo),
      [...shadowsOf(list, repo), ...changes.filter((c) => c.repo === repo)],
    ),
  }));

  return { levels, byRepo, requests: list };
}

// The titles of the requests these numbers name, to show next to a case.
export function titlesOf(requests: RequestRecord[], numbers: Iterable<number>): Record<string, string> {
  const wanted = new Set(numbers);

  return Object.fromEntries(requests.filter((r) => wanted.has(r.number)).map((r) => [String(r.number), r.title ?? '']));
}
