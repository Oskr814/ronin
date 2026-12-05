import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { sameLogin } from '@platform/github/login.js';
import type { ChangeActivity, Release, WorkActivity } from '@platform/integrations/contract/activity.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import type { MIssue, MPr, MRelease, TeamData } from './types.js';
import type { MetricsWorkspace } from './sync.js';

// What Métricas computes from (#839): the rows sync.ts kept of the
// workspaces shown, with each person as ronin knows them. A person is their
// username in ronin when an account of theirs is linked (identity_accounts,
// or who they are in Linear), so their Linear issues and their pull
// requests are one row; if not, as the integration names them.

// As kept: JSON, its dates in ISO.
type Stored<T> = T extends Date ? string : T extends Array<infer U> ? Array<Stored<U>> : T extends object ? { [K in keyof T]: Stored<T[K]> } : T;

// owner/repo#12 opens as it is; another tracker's key, under its workspace.
const GITHUB_KEY = /^[^/\s]+\/[^#\s]+#\d+$/;
export const itemId = (slug: string, key: string) => (GITHUB_KEY.test(key) ? key : `${slug}/${key}`);

// Who each account is, by `<integration>:<id>`.
async function people(db: Db): Promise<Map<string, string>> {
  const [accounts, linear] = await Promise.all([
    db
      .selectFrom('identity_accounts')
      .innerJoin('users', 'users.id', 'identity_accounts.user_id')
      .select(['identity_accounts.integration', 'identity_accounts.external_id', 'users.login', 'users.name'])
      .execute(),
    db.selectFrom('users').select(['login', 'name', 'linear']).where('linear', 'is not', null).execute(),
  ]);
  const out = new Map<string, string>();
  for (const u of linear) for (const who of Object.values(u.linear ?? {})) out.set(`linear:${who.id}`, u.login ?? u.name);
  for (const a of accounts) out.set(`${a.integration}:${a.external_id}`, a.login ?? a.name);

  return out;
}

// The attempts of each change of these repos, by its key, as the model counts them (#501, B2c).
async function attempts(db: Db, repos: string[]): Promise<Map<string, number>> {
  if (!repos.length) return new Map();

  const rows = await db
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .innerJoin('projects', 'projects.id', 'changes.project_id')
    .select(['external_refs.external_id', 'changes.attempts'])
    .where('projects.repo', 'in', repos)
    .where('changes.attempts', '>', 0)
    .execute();

  return new Map(rows.map((r) => [r.external_id, r.attempts]));
}

export async function readTeamData(workspaces: MetricsWorkspace[], db: Db = getDb()): Promise<TeamData> {
  if (!workspaces.length) return { issues: [], prs: [], releases: [] };

  const [rows, known, tries, integrations] = await Promise.all([
    db
      .selectFrom('metrics_items')
      .select(['workspace_id', 'kind', 'data', 'connection_id'])
      .where(
        'workspace_id',
        'in',
        workspaces.map((w) => w.id),
      )
      .execute(),
    people(db),
    attempts(
      db,
      workspaces.flatMap((w) => w.repos),
    ),
    db.selectFrom('connections').select(['id', 'integration']).execute(),
  ]);
  const integrationOf = new Map(integrations.map((c) => [c.id, c.integration]));
  const slugOf = new Map(workspaces.map((w) => [w.id, w.slug]));
  const person = (connectionId: string) => (who: IdentityRef | null) => {
    if (!who) return '';
    // ronin's own account is ronin's row.
    if (who.login && sameLogin(who.login, config.githubLogin)) return who.login;

    return known.get(`${integrationOf.get(connectionId)}:${who.id}`) ?? who.login ?? who.id;
  };

  const issues: MIssue[] = [];
  const prs: MPr[] = [];
  const releases: MRelease[] = [];
  for (const r of rows) {
    const slug = slugOf.get(r.workspace_id)!;
    const who = person(r.connection_id);
    if (r.kind === 'work') {
      const w = r.data as unknown as Stored<WorkActivity>;
      issues.push({
        id: itemId(slug, w.key),
        key: w.key,
        title: w.title,
        createdAt: w.createdAt,
        updatedAt: w.updatedAt,
        closedAt: w.closedAt,
        reason: w.closedReason,
        assignees: w.assignees.map(who),
        labels: w.labels,
        reopenedAt: w.reopenedAt,
      });
    } else if (r.kind === 'change') {
      const c = r.data as unknown as Stored<ChangeActivity> & { repo: string };
      prs.push({
        id: itemId(slug, c.key),
        key: c.key,
        repo: c.repo,
        title: c.title,
        author: who(c.author),
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        mergedAt: c.mergedAt,
        closedAt: c.closedAt,
        draft: c.draft,
        readyAt: c.readyAt,
        requests: c.requests.map((q) => ({ reviewer: who(q.reviewer), at: q.at })),
        reviews: c.reviews.map((v) => ({ author: who(v.author), state: v.state, at: v.at })),
        attempts: tries.get(c.key) ?? 0,
        closes: c.closes,
      });
    } else {
      const x = r.data as unknown as Stored<Release> & { repo: string };
      releases.push({ repo: x.repo, tag: x.tag, publishedAt: x.publishedAt, prerelease: x.prerelease });
    }
  }

  return { issues, prs, releases };
}
