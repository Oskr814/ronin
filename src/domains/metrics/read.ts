import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import type { ChangeActivity, Release, WorkActivity } from '@platform/integrations/contract/activity.js';
import { sameIdentity, type IdentityRef } from '@platform/integrations/contract/common.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';
import type { MIssue, MPr, MRelease, TeamData } from './types.js';
import type { MetricsWorkspace } from './sync.js';

// What Métricas computes from (#839): the rows sync.ts kept of the
// workspaces shown, with each person as ronin knows them. A person is their
// username in ronin when an account of theirs is linked (identity_accounts,
// or who they are in Linear), so their Linear issues and their pull
// requests are one row; if not, as the integration names them.
//
// What's ronin's comes from the model, not from who the tracker names: a
// work ronin carried (it took it, or opened a change for it) is ronin's,
// and so is each change the model has. With Linear, ronin writes with a
// person's key, and the tracker can't tell the two apart.

// ronin's row: its GitHub account, or its name without one.
export const roninName = () => config.githubLogin || 'ronin';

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

const notImported = sql<boolean>`(works.options->'imported') is null`;

// What ronin carried in these workspaces, by `<workspace id>:<key>`.
async function roninsOwn(db: Db, workspaceIds: string[]): Promise<{ works: Set<string>; changes: Set<string> }> {
  const [works, changes] = await Promise.all([
    db
      .selectFrom('works')
      .select(['works.workspace_id', 'works.key'])
      .where('works.workspace_id', 'in', workspaceIds)
      .where('works.key', 'is not', null)
      .where((eb) =>
        eb.or([
          eb('works.state', 'in', ['in_progress', 'in_review']),
          // One the team did and someone imported (#1292) isn't ronin's, nor for its linked pull requests.
          eb.and([eb('works.state', '=', 'done'), notImported]),
          eb.exists(
            eb
              .selectFrom('changes')
              .select('changes.id')
              .whereRef('changes.work_id', '=', 'works.id')
              .where((c) => c.or([c('changes.linked_by', 'is', null), notImported])),
          ),
        ]),
      )
      .execute(),
    db
      .selectFrom('changes')
      .innerJoin('projects', 'projects.id', 'changes.project_id')
      .innerJoin('external_refs', (join) =>
        join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
      )
      .select(['projects.workspace_id', 'external_refs.external_id'])
      .leftJoin('works', 'works.id', 'changes.work_id')
      .where('projects.workspace_id', 'in', workspaceIds)
      .where((eb) => eb.or([eb('changes.linked_by', 'is', null), notImported]))
      .execute(),
  ]);

  return {
    works: new Set(works.map((w) => `${w.workspace_id}:${w.key}`)),
    changes: new Set(changes.map((c) => `${c.workspace_id}:${c.external_id}`)),
  };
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

// Who ronin itself is in a connection: its own account (the App's bot, the
// service account), never a person's. null with a personal one (ronin
// writes as the dev, or with someone's Linear key) or when it can't be read.
export type RoninAccountOf = (connectionId: string, role: 'issues' | 'code') => Promise<IdentityRef | null>;

const registryAccount: RoninAccountOf = (connectionId, role) =>
  resolveIntegration(connectionId, role).then(
    ({ actor }) => (actor.distinctActor ? actor.identity : null),
    () => null,
  );

// ronin's account in each connection the rows come from, by connection.
async function roninAccounts(rows: Array<{ kind: string; connection_id: string }>, accountOf: RoninAccountOf): Promise<Map<string, IdentityRef | null>> {
  const roles = new Map(rows.map((r) => [r.connection_id, r.kind === 'work' ? ('issues' as const) : ('code' as const)]));
  const accounts = await Promise.all([...roles].map(async ([id, role]) => [id, await accountOf(id, role)] as const));

  return new Map(accounts);
}

export async function readTeamData(workspaces: MetricsWorkspace[], db: Db = getDb(), accountOf: RoninAccountOf = registryAccount): Promise<TeamData> {
  if (!workspaces.length) return { issues: [], prs: [], releases: [] };

  const ids = workspaces.map((w) => w.id);
  const [rows, known, tries, integrations, own] = await Promise.all([
    db.selectFrom('metrics_items').select(['workspace_id', 'kind', 'data', 'connection_id']).where('workspace_id', 'in', ids).execute(),
    people(db),
    attempts(
      db,
      workspaces.flatMap((w) => w.repos),
    ),
    db.selectFrom('connections').select(['id', 'integration']).execute(),
    roninsOwn(db, ids),
  ]);
  const ronin = roninName();
  const accounts = await roninAccounts(rows, accountOf);
  const integrationOf = new Map(integrations.map((c) => [c.id, c.integration]));
  const slugOf = new Map(workspaces.map((w) => [w.id, w.slug]));
  const person = (connectionId: string) => (who: IdentityRef | null) => {
    if (!who) return '';
    // ronin's own account is ronin's row.
    if (sameIdentity(who, accounts.get(connectionId) ?? null)) return ronin;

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
        // A work ronin carried is ronin's, whoever the tracker has it assigned to.
        assignees: own.works.has(`${r.workspace_id}:${w.key}`) ? [ronin] : w.assignees.map(who),
        reopenedAt: w.reopenedAt,
      });
    } else if (r.kind === 'change') {
      const c = r.data as unknown as Stored<ChangeActivity> & { repo: string };
      prs.push({
        id: itemId(slug, c.key),
        key: c.key,
        repo: c.repo,
        title: c.title,
        author: own.changes.has(`${r.workspace_id}:${c.key}`) ? ronin : who(c.author),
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
