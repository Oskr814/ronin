import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { checkLinearKey, type LinearCheck } from '@platform/linear/linear-api.js';
import { applyLinearKeys } from '@platform/integrations/registry/boot.js';
import { openCredential, setConnectionCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { recordEvent } from '@domains/work/events.js';
import { record, SettingsError } from './settings.js';

// Linear in a workspace (#501, PR 1 of the plan of 16 Nov), admins only: the
// connection (one per Linear organization, the installation's, with its
// API key sealed) and the workspace's team, its scope. Choosing Linear for
// the workspace's issues comes when ronin can take work from it (PR 3).
//   POST /api/settings/integrations/linear/key?workspace=   { key, connection? }
//   POST /api/settings/integrations/linear/team?workspace=  { connection, team }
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

// What the workspace's Linear page shows: the connections with whether each
// answers, the workspace's team, and which connection its repos already
// use in repos.json, to start from.
export async function linearView(db: Querier, slug?: string | null) {
  const workspace = await db
    .selectFrom('workspaces')
    .select(['id', 'issues_scope'])
    .where('slug', '=', slug || 'default')
    .executeTakeFirst();
  const rows = await linearRows(db);
  const key = config.connectionsKey;
  const connections: LinearConnectionView[] = await Promise.all(
    rows.map(async (row) => {
      const value = openCredential(row.credential_sealed, key);
      return {
        id: row.id,
        name: row.name,
        credential: Boolean(value),
        check: value ? await checked(row.id, value) : null,
        apiKeyEnv: typeof row.config.apiKeyEnv === 'string' ? row.config.apiKeyEnv : null,
      };
    }),
  );
  const envs = workspace
    ? (
        await db
          .selectFrom('projects')
          .select(sql<string | null>`config->'linear'->>'apiKeyEnv'`.as('env'))
          .where('workspace_id', '=', workspace.id)
          .execute()
      ).flatMap((p) => (p.env ? [p.env] : []))
    : [];
  const suggested = connections.find((c) => c.apiKeyEnv && envs.includes(c.apiKeyEnv))?.id ?? null;
  return { connections, scope: scopeOf(workspace?.issues_scope), suggested };
}

// A key for Linear: it has to answer before it's kept. Into the connection
// asked for, or the one of its organization, or a new one. The workspace
// starts from it, if it had none.
export async function setLinearKey(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = needDb();
  if (!config.connectionsKey) throw new SettingsError('falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar', { status: 409 });
  const value = typeof body.key === 'string' ? body.key.trim() : '';
  if (!value || value.length > 512 || /\s/.test(value)) throw new SettingsError('pega la key, sin espacios');
  const check = await checkLinearKey(value);
  if (!check.ok || !check.org) throw new SettingsError(check.error ?? 'Linear no responde con esa key', { status: 422 });

  const rows = await linearRows(db);
  const asked = typeof body.connection === 'string' ? rows.find((r) => r.id === body.connection) : undefined;
  if (body.connection && !asked) throw new SettingsError('esa conexión de Linear no existe', { status: 404 });
  let target = asked;
  if (!target)
    for (const row of rows) {
      const open = openCredential(row.credential_sealed, config.connectionsKey);
      if (open && (await checked(row.id, open)).org?.urlKey === check.org.urlKey) target = row;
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
  const before = target ? openCredential(target.credential_sealed, config.connectionsKey) : null;
  await setConnectionCredential(db, id, value, config.connectionsKey, login);
  checks.set(id, { at: Date.now(), value: check });
  await applyLinearKeys(db);
  await record({ login, what: `${WHAT} · key`, from: before ? 'guardada' : 'sin key', to: `de ${check.org.name}` });

  const workspace = await workspaceBySlug(db, slug);
  const scope = workspace ? (await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirst())?.issues_scope : null;
  if (workspace && !scopeOf(scope) && check.teams?.length === 1) await saveTeam(db, login, workspace, id, check.teams[0]);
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
