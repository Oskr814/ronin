import type { Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { BLOCK_LABELED, GITHUB_KEY } from './keys.js';

// What of the model may still change outside ronin (#1293): what the
// periodic queries ask for (apps/api/jobs/watch/). What reached a final
// state isn't here.

export interface OpenChange {
  repo: string;
  number: number;
  // The head the model has: a new one is a push.
  headSha: string | null;
  // Only of someone else's: whether its checks were running when the repository was last read.
  checking?: boolean;
}

// Every open pull request of the model, ronin's and the ones linked by hand (#945).
export async function openChanges(db: Db): Promise<OpenChange[]> {
  const rows = await db
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.head_sha', 'external_refs.external_id'])
    .where('changes.state', '=', 'open')
    .execute();

  return rows.flatMap((r) => {
    const match = GITHUB_KEY.exec(r.external_id);
    return match ? [{ repo: match[1], number: Number(match[2]), headSha: r.head_sha }] : [];
  });
}

// The open pull requests the dashboard lists besides the model's, as the
// repository's last read has them (0113).
export async function shownChanges(db: Db): Promise<OpenChange[]> {
  const rows = await db.selectFrom('repo_changes').select(['repo', 'number', 'shown']).where('state', '=', 'open').execute();

  return rows.flatMap(({ repo, number, shown }) => {
    const { headRefOid, checks } = (shown ?? {}) as { headRefOid?: string; checks?: Array<{ outcome: string }> };
    return [{ repo, number, headSha: headRefOid ?? null, checking: Boolean(checks?.some((c) => c.outcome === 'pending')) }];
  });
}

export interface TrackerSource {
  connectionId: string;
  workspace: string;
  repos: string[];
}

// The trackers without an ETag to ask with (Linear, JIRA), with their
// workspace's repositories: what changed in one comes in one query.
export async function trackerSources(db: Db): Promise<TrackerSource[]> {
  const rows = await db
    .selectFrom('workspaces')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select(['connections.id', 'workspaces.slug', 'projects.repo'])
    .where('connections.integration', '!=', 'github')
    .where('connections.disabled_at', 'is', null)
    .orderBy('projects.repo')
    .execute();
  const sources = new Map<string, TrackerSource>();
  for (const { id, slug, repo } of rows) {
    const key = `${id} ${slug}`;
    const source = sources.get(key) ?? { connectionId: id, workspace: slug, repos: [] };
    source.repos.push(repo);
    sources.set(key, source);
  }

  return [...sources.values()];
}

// The repositories of the unfinished works behind these issues: the ones
// whose planner has something to do with the change.
export async function reposOfIssues(db: Db, connectionId: string, issues: string[]): Promise<string[]> {
  if (!issues.length) return [];

  const rows = await db
    .selectFrom('external_refs')
    .innerJoin('works', 'works.id', 'external_refs.entity_id')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .select('projects.repo')
    .distinct()
    .where('external_refs.entity_type', '=', 'work')
    .where('external_refs.kind', '=', 'work')
    .where('external_refs.connection_id', '=', connectionId)
    .where('external_refs.external_id', 'in', issues)
    .where('works.state', 'not in', ['done', 'discarded'])
    .orderBy('projects.repo')
    .execute();

  return rows.map((r) => r.repo);
}

export interface WaitingWork {
  workId: string;
  key: string | null;
  repo: string;
  ref: ExternalRef;
}

// The works that wait for a person's answer in their tracker's issue: a
// comment doesn't always move the issue's date there.
export async function worksAwaitingAnswer(db: Db, connectionId: string): Promise<WaitingWork[]> {
  const rows = await db
    .selectFrom('blocks')
    .innerJoin('works', 'works.id', 'blocks.entity_id')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'works.id').on('external_refs.entity_type', '=', 'work').on('external_refs.kind', '=', 'work'),
    )
    .select(['works.id', 'works.key', 'projects.repo', 'external_refs.external_id'])
    .distinct()
    .where('blocks.entity_type', '=', 'work')
    .where('blocks.reason', '=', BLOCK_LABELED)
    .where('blocks.resolved_at', 'is', null)
    .where('works.state', 'not in', ['done', 'discarded'])
    .where('external_refs.connection_id', '=', connectionId)
    .execute();

  return rows.map((r) => ({ workId: r.id, key: r.key, repo: r.repo, ref: { connectionId, kind: 'work', id: r.external_id } }));
}
