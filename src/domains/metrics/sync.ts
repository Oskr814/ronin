import { getDb, type Db } from '@platform/db/db.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { Cursor, Page } from '@platform/integrations/contract/common.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';

// What Métricas knows of a workspace's work (#839), brought up to date
// from its integrations by their contract (contract/activity.ts): the works
// of its tracker, and the changes and releases of its repos in its code
// host. Each one a row of metrics_items; where each read left off, in
// sync_cursors, per connection and scope. The first read brings
// HISTORY_DAYS back, and everything open however old.

export const HISTORY_DAYS = 180;
const DAY = 86_400_000;

export interface MetricsWorkspace {
  id: string;
  slug: string;
  name: string;
  repos: string[];
  issuesConnection: string | null;
  codeConnection: string | null;
}

export interface SyncDeps {
  db?: Db;
  issues?: (connectionId: string) => Promise<IssuesIntegration>;
  code?: (connectionId: string) => Promise<CodeIntegration>;
  now?: number;
}

// The workspaces, with their repos still worked on.
export async function metricsWorkspaces(db: Db = getDb()): Promise<MetricsWorkspace[]> {
  const rows = await db
    .selectFrom('workspaces')
    .leftJoin('projects', (join) => join.onRef('projects.workspace_id', '=', 'workspaces.id').on('projects.archived_at', 'is', null))
    .select(['workspaces.id', 'workspaces.slug', 'workspaces.name', 'workspaces.issues_connection_id', 'workspaces.code_connection_id', 'projects.repo'])
    .orderBy('workspaces.slug')
    .orderBy('projects.repo')
    .execute();
  const out = new Map<string, MetricsWorkspace>();
  for (const r of rows) {
    const ws = out.get(r.id) ?? {
      id: r.id,
      slug: r.slug,
      name: r.name,
      repos: [],
      issuesConnection: r.issues_connection_id,
      codeConnection: r.code_connection_id,
    };
    if (r.repo) ws.repos.push(r.repo);
    out.set(r.id, ws);
  }

  return [...out.values()];
}

// When the workspace was last read: its cursors' last move.
export async function lastSync(ws: MetricsWorkspace, db: Db = getDb()): Promise<string | null> {
  const scopes = ws.repos.flatMap((r) => [`metrics:works:${r}`, `metrics:changes:${r}`]);
  if (!scopes.length) return null;

  const row = await db
    .selectFrom('sync_cursors')
    .select((eb) => eb.fn.max('updated_at').as('at'))
    .where('scope', 'in', scopes)
    .executeTakeFirst();

  return row?.at ? new Date(row.at).toISOString() : null;
}

async function cursorOf(db: Db, connectionId: string, scope: string): Promise<Cursor | null> {
  const row = await db.selectFrom('sync_cursors').select('cursor').where('connection_id', '=', connectionId).where('scope', '=', scope).executeTakeFirst();

  return row?.cursor ?? null;
}

async function saveCursor(db: Db, connectionId: string, scope: string, cursor: Cursor): Promise<void> {
  await db
    .insertInto('sync_cursors')
    .values({ connection_id: connectionId, scope, cursor })
    .onConflict((oc) => oc.columns(['connection_id', 'scope']).doUpdateSet({ cursor, updated_at: new Date().toISOString() }))
    .execute();
}

type Kind = 'work' | 'change' | 'release';

async function keep(db: Db, ws: MetricsWorkspace, kind: Kind, connectionId: string, items: Array<{ key: string } & object>): Promise<void> {
  for (const item of items) {
    const data = JSON.stringify(item);
    await db
      .insertInto('metrics_items')
      .values({ workspace_id: ws.id, kind, key: item.key, connection_id: connectionId, data })
      .onConflict((oc) => oc.columns(['workspace_id', 'kind', 'key']).doUpdateSet({ connection_id: connectionId, data, updated_at: new Date().toISOString() }))
      .execute();
  }
}

// Every page from where the scope left off, each one kept before the next.
async function readAll<T extends { key: string }>(
  db: Db,
  ws: MetricsWorkspace,
  kind: Kind,
  connectionId: string,
  scope: string,
  read: (cursor: Cursor | null) => Promise<Page<T>>,
  extra: (item: T) => object = () => ({}),
): Promise<void> {
  let cursor = await cursorOf(db, connectionId, scope);
  for (;;) {
    const page = await read(cursor);
    await keep(
      db,
      ws,
      kind,
      connectionId,
      page.items.map((i) => ({ ...i, ...extra(i) })),
    );
    await saveCursor(db, connectionId, scope, page.next);
    cursor = page.next;
    if (!page.hasMore) return;
  }
}

// Brings the workspace up to date. An integration that doesn't tell its
// history (no `activity`) adds nothing.
export async function syncWorkspace(ws: MetricsWorkspace, deps: SyncDeps = {}): Promise<void> {
  const db = deps.db ?? getDb();
  const now = deps.now ?? Date.now();
  const since = new Date(now - HISTORY_DAYS * DAY);
  const registry = deps.issues && deps.code ? null : connectionRegistry();
  const issuesOf = deps.issues ?? ((id: string) => registry!.resolve(id, 'issues'));
  const codeOf = deps.code ?? ((id: string) => registry!.resolve(id, 'code'));

  if (ws.issuesConnection) {
    const issues = await issuesOf(ws.issuesConnection);
    // Repo by repo: a tracker with a scope of its own (a Linear team)
    // ignores the repo and tells the same works, kept once.
    if (issues.activity)
      for (const repo of ws.repos)
        await readAll(db, ws, 'work', ws.issuesConnection, `metrics:works:${repo}`, (cursor) => issues.activity!(cursor, { since, project: { repo } }));
  }

  if (ws.codeConnection) {
    const code = await codeOf(ws.codeConnection);
    for (const repo of ws.repos) {
      if (code.activity)
        await readAll(
          db,
          ws,
          'change',
          ws.codeConnection,
          `metrics:changes:${repo}`,
          (cursor) => code.activity!({ repo }, cursor, { since }),
          () => ({ repo }),
        );
      if (code.releases) {
        const releases = await code.releases({ repo }, since);
        await db.deleteFrom('metrics_items').where('workspace_id', '=', ws.id).where('kind', '=', 'release').where('key', 'like', `${repo}@%`).execute();
        await keep(
          db,
          ws,
          'release',
          ws.codeConnection,
          releases.map((r) => ({ ...r, key: `${repo}@${r.tag}`, repo })),
        );
      }
    }
  }
}
