import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { checkJira, openedJira, sealedJira, validSite, type JiraCheck } from '@platform/integrations/jira/credential.js';
import { openCredential, setConnectionCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { recordEvent } from '@domains/model/work/events.js';
import { record, SettingsError } from './settings.js';

// JIRA in a workspace (#501), admins only: its connection (one per site and
// person, the installation's, with the e-mail and API token sealed; two
// workspaces with the same ones share it) and the workspace's project, its
// scope. A workspace has one JIRA: to use another, its connection is taken
// out first.
//   POST /api/settings/integrations/jira/key?workspace=      { site, email, token }
//   POST /api/settings/integrations/jira/project?workspace=  { connection, project }
//   POST /api/settings/integrations/jira/remove?workspace=   takes the workspace's connection out

// The workspace's JIRA project, in `workspaces.issues_scope`.
export interface JiraScope {
  connectionId: string;
  projectKey: string;
  projectName: string;
}

export interface JiraConnectionView {
  id: string;
  name: string;
  site: string | null;
  credential: boolean;
  check: JiraCheck | null;
}

// A credential is checked against JIRA once a minute at most: each view of
// the workspace's page reads its connection.
const checks = new Map<string, { at: number; value: JiraCheck }>();
async function checked(id: string, opened: string): Promise<JiraCheck> {
  const memo = checks.get(id);
  if (memo && Date.now() - memo.at < 60_000) return memo.value;

  const credential = openedJira(opened);
  const value = credential ? await checkJira(credential) : { ok: false, error: 'La credencial guardada no es de JIRA: hay que conectarla de nuevo' };
  checks.set(id, { at: Date.now(), value });

  return value;
}

const needDb = (): Querier => getDb();

const jiraRows = (db: Querier) =>
  db
    .selectFrom('connections')
    .select(['id', 'name', 'config', 'credential_sealed'])
    .where('integration', '=', 'jira')
    .where('disabled_at', 'is', null)
    .orderBy('id')
    .execute();

export const jiraScopeOf = (scope: Record<string, unknown> | null | undefined): JiraScope | null => {
  const jira = scope?.jira as JiraScope | undefined;
  return jira?.connectionId && jira.projectKey ? jira : null;
};

const connectionOfScope = (scope: Record<string, unknown> | null | undefined): string | null =>
  ((scope?.jira as { connectionId?: string } | undefined)?.connectionId ?? null) || null;

async function workspaceConnection(db: Querier, scope: unknown) {
  const own = connectionOfScope(scope as Record<string, unknown> | null);
  return own ? ((await jiraRows(db)).find((r) => r.id === own) ?? null) : null;
}

const where = (workspace: { slug: string; name: string }) =>
  workspace.slug === 'default' ? 'Integraciones · JIRA' : `Integraciones · ${workspace.name} · JIRA`;

// What the workspace's JIRA page shows: its connection, if it has one,
// with whether it answers, and its project.
export async function jiraView(db: Querier, slug?: string | null) {
  const workspace = await workspaceBySlug(db, slug);
  const row = await workspaceConnection(db, workspace?.issues_scope);
  const opened = row ? openCredential(row.credential_sealed, config.connectionsKey) : null;
  const connections: JiraConnectionView[] = row
    ? [
        {
          id: row.id,
          name: row.name,
          site: typeof row.config.site === 'string' ? row.config.site : null,
          credential: Boolean(opened),
          check: opened ? await checked(row.id, opened) : null,
        },
      ]
    : [];

  return { connections, scope: jiraScopeOf(workspace?.issues_scope) };
}

// A site, an e-mail and an API token: JIRA has to take them before they're
// kept. A workspace that already has its connection refuses another. The
// same site and person as another workspace's uses that connection; any
// other, a new one. With one project, it's chosen.
export async function setJiraCredential(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = needDb();
  if (!config.connectionsKey) throw new SettingsError('falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar', { status: 409 });
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });

  const site = validSite(typeof body.site === 'string' ? body.site : '');
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!site) throw new SettingsError('el sitio es https://<nombre>.atlassian.net');
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new SettingsError('falta el correo de la cuenta de Atlassian');
  if (!token || token.length > 1024 || /\s/.test(token)) throw new SettingsError('pega el API token, sin espacios');

  const scope = (await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow()).issues_scope;
  const current = await workspaceConnection(db, scope);
  if (current && openCredential(current.credential_sealed, config.connectionsKey))
    throw new SettingsError(`este workspace ya tiene JIRA conectado (${current.name}): quítalo antes de conectar otro`, { status: 409 });

  const check = await checkJira({ site, email, token });
  if (!check.ok || !check.account) throw new SettingsError(check.error ?? 'JIRA no responde con esos datos', { status: 422 });

  // The connection it had without its credential, or the one of the same site and person.
  let target = current ?? undefined;
  let shared = false;
  if (!target)
    for (const row of await jiraRows(db)) {
      const opened = openedJira(openCredential(row.credential_sealed, config.connectionsKey));
      if (opened?.site === site && (await checked(row.id, sealedJira(opened))).account?.id === check.account.id) {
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
          integration: 'jira',
          name: `JIRA · ${new URL(site).hostname.split('.')[0]}`,
          roles: ['issues'],
          // An API token is a person's: ronin writes in JIRA as them.
          actor_profile: 'personal',
          credential_kind: 'api_key',
          config: JSON.stringify({ site }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await recordEvent(
        trx,
        { source: 'integrations', connectionId: id },
        { entity: { type: 'connection', id }, kind: 'connection.created', payload: { by: login, integration: 'jira' } },
      );
      return id;
    }));
  // Another workspace's working credential stays: this one only joins its connection.
  if (!shared) {
    const value = sealedJira({ site, email, token });
    await setConnectionCredential(db, id, value, config.connectionsKey, login);
    checks.set(id, { at: Date.now(), value: check });
  }
  await record({
    login,
    what: `${where(workspace)} · conexión`,
    from: 'sin conectar',
    to: `${site} (${check.account.name})${shared ? ', la que ya estaba' : ''}`,
  });

  const only = check.projects?.length === 1 ? check.projects[0] : null;
  if (only) await saveProject(db, login, workspace, id, only);
  else
    await db
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ ...scope, jira: { connectionId: id } }) })
      .where('id', '=', workspace.id)
      .execute();
}

// The workspace's JIRA out: its connection and its project. If its issues
// were JIRA's, ronin takes no work until others are chosen. The
// connection's credential goes only when no other workspace uses it.
export async function removeJira(login: string, slug?: string | null): Promise<void> {
  const db = needDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const row = await db.selectFrom('workspaces').select(['issues_scope', 'issues_connection_id']).where('id', '=', workspace.id).executeTakeFirstOrThrow();
  const current = await workspaceConnection(db, row.issues_scope);
  if (!current) throw new SettingsError('este workspace no tiene JIRA conectado', { status: 404 });

  const scope = { ...(row.issues_scope ?? {}) };
  delete scope.jira;
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify(scope), ...(row.issues_connection_id === current.id ? { issues_connection_id: null } : {}) })
      .where('id', '=', workspace.id)
      .execute();
    const others = await trx
      .selectFrom('workspaces')
      .select('id')
      .where('id', '!=', workspace.id)
      .where(sql<boolean>`issues_scope->'jira'->>'connectionId' = ${current.id}`)
      .execute();
    if (!others.length) await trx.updateTable('connections').set({ disabled_at: new Date(), credential_sealed: null }).where('id', '=', current.id).execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId: current.id },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.jira_removed', payload: { by: login } },
    );
  });
  checks.delete(current.id);
  await record({ login, what: `${where(workspace)} · conexión`, from: current.name, to: 'sin conectar' });
}

// The workspace's project: one of those the connection's token sees.
export async function setJiraProject(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = needDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const row = (await jiraRows(db)).find((r) => r.id === body.connection);
  const opened = row ? openCredential(row.credential_sealed, config.connectionsKey) : null;
  if (!row || !opened) throw new SettingsError('esa conexión de JIRA no tiene su token', { status: 409 });

  const project = (await checked(row.id, opened)).projects?.find((p) => p.key === body.project);
  if (!project) throw new SettingsError('ese proyecto no está entre los que ve el token', { status: 422 });

  await saveProject(db, login, workspace, row.id, project);
}

async function saveProject(
  db: Querier,
  login: string,
  workspace: { id: string; slug: string; name: string },
  connectionId: string,
  project: { key: string; name: string },
): Promise<void> {
  const current = (await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow()).issues_scope;
  const before = jiraScopeOf(current);
  const jira: JiraScope = { connectionId, projectKey: project.key, projectName: project.name };
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ ...current, jira }) })
      .where('id', '=', workspace.id)
      .execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.jira_project', payload: { by: login, project: project.key } },
    );
  });
  await record({
    login,
    what: `${where(workspace)} · proyecto`,
    from: before ? `${before.projectName} (${before.projectKey})` : 'sin elegir',
    to: `${project.name} (${project.key})`,
  });
}
