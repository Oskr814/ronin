import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { checkLinearKey, type LinearCheck } from '@platform/linear/linear-api.js';
import { applyLinearKeys } from '@platform/integrations/registry/boot.js';
import { openCredential, setConnectionCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { recordEvent } from '@domains/work/events.js';
import { record, SettingsError } from './settings.js';

// Linear in a workspace (#501, PR 1 of the plan of 16 Nov), admins only: its
// connection (one per Linear organization, the installation's, with its
// API key sealed; two workspaces of the same organization share it) and
// the workspace's team, its scope. A workspace has one Linear organization:
// to use another, its connection is taken out first.
//   POST /api/settings/integrations/linear/key?workspace=     { key }
//   POST /api/settings/integrations/linear/team?workspace=    { connection, team }
//   POST /api/settings/integrations/linear/remove?workspace=  takes the workspace's connection out
// The connections repos.json names (`linear.apiKeyEnv`) are here too: their
// key moved from .env (migrateCredentials), and what reads Linear today
// reads it from there (applyLinearKeys).

const WHAT = 'Integraciones · Linear';

// The workspace's Linear team, in `workspaces.issues_scope`.
export interface LinearScope {
  connectionId: string;
  teamId: string;
  teamKey: string;
  teamName: string;
}

export interface LinearConnectionView {
  id: string;
  name: string;
  credential: boolean;
  check: LinearCheck | null;
  // From repos.json: the env var it stands for.
  apiKeyEnv: string | null;
}

// A key is checked against Linear once a minute at most: each view of the
// workspace's page reads every connection.
const checks = new Map<string, { at: number; value: LinearCheck }>();
async function checked(id: string, key: string): Promise<LinearCheck> {
  const memo = checks.get(id);
  if (memo && Date.now() - memo.at < 60_000) return memo.value;
  const value = await checkLinearKey(key);
  checks.set(id, { at: Date.now(), value });
  return value;
}

const needDb = (): Querier => {
  const db = getDb();
  if (!db) throw new SettingsError('las integraciones viven en la base de datos: hace falta DATABASE_URL', { status: 409 });
  return db;
};

const linearRows = (db: Querier) =>
  db
    .selectFrom('connections')
    .select(['id', 'name', 'config', 'credential_sealed'])
    .where('integration', '=', 'linear')
    .where('credential_kind', '=', 'api_key')
    .where('disabled_at', 'is', null)
    .orderBy('id')
    .execute();

export const scopeOf = (scope: Record<string, unknown> | null | undefined): LinearScope | null => {
  const linear = scope?.linear as LinearScope | undefined;
  return linear?.connectionId && linear.teamId ? linear : null;
};

// The workspace's connection, with its team chosen or not yet.
const connectionOfScope = (scope: Record<string, unknown> | null | undefined): string | null =>
  ((scope?.linear as { connectionId?: string } | undefined)?.connectionId ?? null) || null;

// The workspace's Linear connection: the one in its scope, or, before it chose
// one, the one its repos name in repos.json (`linear.apiKeyEnv`).
async function workspaceConnection(db: Querier, workspace: { id: string; issues_scope: unknown } | undefined) {
  const rows = await linearRows(db);
  const own = connectionOfScope(workspace?.issues_scope as Record<string, unknown> | null);
  if (own) return rows.find((r) => r.id === own) ?? null;
  if (!workspace) return null;
  const envs = (
    await db
      .selectFrom('projects')
      .select(sql<string | null>`config->'linear'->>'apiKeyEnv'`.as('env'))
      .where('workspace_id', '=', workspace.id)
      .where('archived_at', 'is', null)
      .execute()
  ).flatMap((p) => (p.env ? [p.env] : []));
  return rows.find((r) => typeof r.config.apiKeyEnv === 'string' && envs.includes(r.config.apiKeyEnv)) ?? null;
}

// What the workspace's Linear page shows: its connection, if it has one,
// with whether it answers, and its team.
export async function linearView(db: Querier, slug?: string | null) {
  const workspace = await db
    .selectFrom('workspaces')
    .select(['id', 'issues_scope'])
    .where('slug', '=', slug || 'default')
    .executeTakeFirst();
  const row = await workspaceConnection(db, workspace);
  const key = config.connectionsKey;
  const connections: LinearConnectionView[] = row
    ? [
        await (async () => {
          const value = openCredential(row.credential_sealed, key);
          return {
            id: row.id,
            name: row.name,
            credential: Boolean(value),
            check: value ? await checked(row.id, value) : null,
            apiKeyEnv: typeof row.config.apiKeyEnv === 'string' ? row.config.apiKeyEnv : null,
          };
        })(),
      ]
    : [];
  return { connections, scope: scopeOf(workspace?.issues_scope), suggested: row?.id ?? null };
}

// A key for Linear: it has to answer before it's kept. A workspace that
// already has its connection refuses another: it's taken out first. One of
// an organization another workspace already connected uses that connection;
// any other, a new one. With one team, it's chosen.
export async function setLinearKey(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = needDb();
  if (!config.connectionsKey) throw new SettingsError('falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar', { status: 409 });
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const value = typeof body.key === 'string' ? body.key.trim() : '';
  if (!value || value.length > 512 || /\s/.test(value)) throw new SettingsError('pega la key, sin espacios');

  const scope = (await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow()).issues_scope;
  const current = await workspaceConnection(db, { id: workspace.id, issues_scope: scope });
  const currentKey = current ? openCredential(current.credential_sealed, config.connectionsKey) : null;
  if (current && currentKey) {
    const org = (await checked(current.id, currentKey)).org;
    throw new SettingsError(`este workspace ya tiene Linear conectado${org ? ` (${org.name})` : ''}: quítalo antes de conectar otra key`, { status: 409 });
  }

  const check = await checkLinearKey(value);
  if (!check.ok || !check.org) throw new SettingsError(check.error ?? 'Linear no responde con esa key', { status: 422 });

  // The connection it had without its key, or the one of the same organization.
  let target = current ?? undefined;
  let shared = false;
  if (!target)
    for (const row of await linearRows(db)) {
      const open = openCredential(row.credential_sealed, config.connectionsKey);
      if (open && (await checked(row.id, open)).org?.urlKey === check.org.urlKey) {
        target = row;
        shared = true;
      }
    }

  const id =
    target?.id ??
    (await db.transaction().execute(async (trx) => {
      const { id } = await trx
        .insertInto('connections')
        .values({
          integration: 'linear',
          name: `Linear · ${check.org!.name}`,
          roles: ['issues'],
          // An API key is a person's: ronin writes in Linear as them (B6c).
          actor_profile: 'personal',
          credential_kind: 'api_key',
          config: JSON.stringify({ org: check.org!.urlKey }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await recordEvent(
        trx,
        { source: 'integrations', connectionId: id },
        { entity: { type: 'connection', id }, kind: 'connection.created', payload: { by: login, integration: 'linear' } },
      );
      return id;
    }));
  // Another workspace's working key stays: this one only joins its connection.
  if (!shared) {
    await setConnectionCredential(db, id, value, config.connectionsKey, login);
    checks.set(id, { at: Date.now(), value: check });
    await applyLinearKeys(db);
  }
  const where = workspace.slug === 'default' ? WHAT : `Integraciones · ${workspace.name} · Linear`;
  await record({ login, what: `${where} · conexión`, from: 'sin conectar', to: `${check.org.name}${shared ? ' (la que ya estaba)' : ''}` });

  const team = check.teams?.length === 1 ? check.teams[0] : null;
  if (team) await saveTeam(db, login, workspace, id, team);
  else
    await db
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ ...scope, linear: { connectionId: id } }) })
      .where('id', '=', workspace.id)
      .execute();
}

// The workspace's Linear out (#713): its connection and its team. If its
// issues were Linear's, ronin takes no work until others are chosen. Its
// repos stop naming a key of repos.json. The connection's key goes only
// when no other workspace uses it.
export async function removeLinear(login: string, slug?: string | null): Promise<void> {
  const db = needDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const row = await db.selectFrom('workspaces').select(['issues_scope', 'issues_connection_id']).where('id', '=', workspace.id).executeTakeFirstOrThrow();
  const current = await workspaceConnection(db, { id: workspace.id, issues_scope: row.issues_scope });
  if (!current) throw new SettingsError('este workspace no tiene Linear conectado', { status: 404 });
  const scope = { ...(row.issues_scope ?? {}) };
  delete scope.linear;
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify(scope), ...(row.issues_connection_id === current.id ? { issues_connection_id: null } : {}) })
      .where('id', '=', workspace.id)
      .execute();
    const projects = await trx.selectFrom('projects').select(['id', 'config']).where('workspace_id', '=', workspace.id).execute();
    for (const p of projects) {
      const linear = p.config.linear as Record<string, unknown> | undefined;
      if (!linear?.apiKeyEnv) continue;
      const { apiKeyEnv: _gone, ...rest } = linear;
      const config = { ...p.config };
      if (Object.keys(rest).length) config.linear = rest;
      else delete config.linear;
      await trx
        .updateTable('projects')
        .set({ config: JSON.stringify(config) })
        .where('id', '=', p.id)
        .execute();
    }
    const others = await trx
      .selectFrom('workspaces')
      .select('id')
      .where('id', '!=', workspace.id)
      .where(sql<boolean>`issues_scope->'linear'->>'connectionId' = ${current.id}`)
      .execute();
    if (!others.length) await trx.updateTable('connections').set({ disabled_at: new Date(), credential_sealed: null }).where('id', '=', current.id).execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId: current.id },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.linear_removed', payload: { by: login } },
    );
  });
  checks.delete(current.id);
  const where = workspace.slug === 'default' ? WHAT : `Integraciones · ${workspace.name} · Linear`;
  await record({ login, what: `${where} · conexión`, from: current.name, to: 'sin conectar' });
}

// The workspace's team: one of those the connection's key sees.
export async function setLinearTeam(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = needDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const row = (await linearRows(db)).find((r) => r.id === body.connection);
  const value = row ? openCredential(row.credential_sealed, config.connectionsKey) : null;
  if (!row || !value) throw new SettingsError('esa conexión de Linear no tiene su key', { status: 409 });
  const team = (await checked(row.id, value)).teams?.find((t) => t.id === body.team);
  if (!team) throw new SettingsError('ese equipo no está entre los que ve la key', { status: 422 });
  await saveTeam(db, login, workspace, row.id, team);
}

async function saveTeam(
  db: Querier,
  login: string,
  workspace: { id: string; slug: string; name: string },
  connectionId: string,
  team: { id: string; key: string; name: string },
): Promise<void> {
  const current = (await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow()).issues_scope;
  const before = scopeOf(current);
  const linear: LinearScope = { connectionId, teamId: team.id, teamKey: team.key, teamName: team.name };
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ ...current, linear }) })
      .where('id', '=', workspace.id)
      .execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.linear_team', payload: { by: login, team: team.key } },
    );
  });
  const where = workspace.slug === 'default' ? WHAT : `Integraciones · ${workspace.name} · Linear`;
  await record({ login, what: `${where} · equipo`, from: before ? `${before.teamName} (${before.teamKey})` : 'sin elegir', to: `${team.name} (${team.key})` });
}
