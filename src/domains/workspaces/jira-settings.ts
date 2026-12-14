import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { fetchTransport, JiraClient } from '@platform/integrations/jira/client.js';
import { openedJira } from '@platform/integrations/jira/credential.js';
import { JiraIssues } from '@platform/integrations/jira/issues.js';
import { settingsOf } from '@platform/integrations/registry/jira.js';
import type { WorkType } from '@platform/integrations/contract/issues.js';
import { openCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { recordEvent } from '@domains/model/work/events.js';
import { record, SettingsError } from './settings.js';
import { jiraScopeOf } from './jira.js';

// What a workspace's JIRA connection does with its project's issues
// (#1022), admins only: the issue type ronin creates them as. It lives in
// the connection's config (`issues.defaultType`), as one connection serves
// one project.
//   POST /api/settings/integrations/jira/type?workspace=  { connection, type }

// The project's types, read once a minute at most: each view of the page reads them.
const reads = new Map<string, { at: number; value: Promise<WorkType[]> }>();

const where = (workspace: { slug: string; name: string }) =>
  workspace.slug === 'default' ? 'Integraciones · JIRA · tipo de incidencia' : `Integraciones · ${workspace.name} · JIRA · tipo de incidencia`;

async function connectionRow(db: Querier, id: string) {
  return db
    .selectFrom('connections')
    .select(['id', 'config', 'credential_sealed'])
    .where('id', '=', id)
    .where('integration', '=', 'jira')
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
}

// The types of the project, each with whether it's the one ronin creates
// with. Null without a credential or a project, or when JIRA doesn't answer.
export async function jiraTypes(db: Querier, connectionId: string, project: string): Promise<WorkType[] | null> {
  const row = await connectionRow(db, connectionId);
  const credential = row ? openedJira(openCredential(row.credential_sealed, config.connectionsKey)) : null;
  if (!row || !credential) return null;

  const key = `${connectionId}:${project}`;
  const had = reads.get(key);
  const types =
    had && Date.now() - had.at < 60_000
      ? had.value
      : new JiraIssues({
          connectionId,
          client: new JiraClient(fetchTransport(credential)),
          site: credential.site,
          project,
          profile: 'personal',
          identity: null,
          settings: async () => settingsOf((await connectionRow(db, connectionId))?.config.issues),
        }).workTypes();
  if (types !== had?.value) reads.set(key, { at: Date.now(), value: types });

  return types.catch(() => {
    if (reads.get(key)?.value === types) reads.delete(key);
    return null;
  });
}

// The type ronin creates the project's issues as: one of the project's.
export async function setJiraType(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = getDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const scope = jiraScopeOf((await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow()).issues_scope);
  if (!scope || scope.connectionId !== body.connection) throw new SettingsError('falta elegir el proyecto de JIRA de este workspace', { status: 409 });

  const row = await connectionRow(db, scope.connectionId);
  reads.delete(`${scope.connectionId}:${scope.projectKey}`);
  const types = await jiraTypes(db, scope.connectionId, scope.projectKey);
  if (!row || !types) throw new SettingsError('JIRA no respondió con los tipos del proyecto', { status: 502 });
  const type = types.find((t) => t.id === body.type);
  if (!type) throw new SettingsError('ese tipo no está entre los del proyecto', { status: 422 });

  const before = types.find((t) => t.default);
  const issues = { ...((row.config.issues ?? {}) as Record<string, unknown>), defaultType: type.id };
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('connections')
      .set({ config: JSON.stringify({ ...row.config, issues }) })
      .where('id', '=', row.id)
      .execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId: row.id },
      { entity: { type: 'connection', id: row.id }, kind: 'connection.jira_type', payload: { by: login, type: type.id } },
    );
  });
  reads.delete(`${scope.connectionId}:${scope.projectKey}`);
  await record({ login, what: where(workspace), from: before?.name ?? 'sin elegir', to: type.name });
}
