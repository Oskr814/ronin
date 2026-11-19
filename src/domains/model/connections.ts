import { recordEvent, type Querier } from '@domains/work/events.js';
import { connectionRow, workspaceBySlug, WORKSPACE_SLUG } from '@platform/integrations/registry/credentials.js';

// The workspace's integrations that are its decision (#501, the plan of 15
// Nov): which one holds its issues. Never the import: someone chooses it.
// `slug`: the workspace (#501, workspaces); `default` without one.
const SOURCE = 'integrations';

// "Usar GitHub Issues" (#501): the workspace's issues on its code
// connection, GitHub, by someone's explicit choice. In the events, with who.
export async function useGithubIssues(db: Querier, by: string, slug?: string | null): Promise<void> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(slug ? `no hay un workspace ${slug}` : 'todavía no hay un workspace: ronin lo arma al importar el modelo');

  const code = await connectionRow(db, workspace.code_connection_id);
  if (!code || code.integration !== 'github' || !code.roles.includes('issues'))
    throw new Error('la conexión de código no es de GitHub: no hay GitHub Issues para usar');

  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ issues_connection_id: code.id }).where('id', '=', workspace.id).execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId: code.id },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.issues_chosen', payload: { by, integration: 'github' } },
    );
  });
}

// "Usar Linear" (#501, B6c): the workspace's issues on the Linear team it
// chose (issues_scope.linear), by someone's explicit choice. In the events,
// with who.
export async function useLinearIssues(db: Querier, by: string, slug?: string | null): Promise<void> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(slug ? `no hay un workspace ${slug}` : 'todavía no hay un workspace: ronin lo arma al importar el modelo');

  const linear = (workspace.issues_scope as { linear?: { connectionId?: string; teamId?: string; teamKey?: string } } | null)?.linear;
  if (!linear?.connectionId || !linear.teamId) throw new Error('el workspace todavía no eligió un equipo de Linear');
  const row = await connectionRow(db, linear.connectionId);
  if (!row || row.integration !== 'linear') throw new Error('la conexión de Linear del equipo ya no está');

  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ issues_connection_id: row.id }).where('id', '=', workspace.id).execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId: row.id },
      {
        entity: { type: 'workspace', id: workspace.id },
        kind: 'workspace.issues_chosen',
        payload: { by, integration: 'linear', team: linear.teamKey ?? linear.teamId },
      },
    );
  });
}

// "Dejar de usar" (#501): the workspace without its issues connection, so
// ronin takes no work until someone chooses one again. In the events, with who.
export async function stopUsingIssues(db: Querier, by: string, slug?: string | null): Promise<void> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace?.issues_connection_id) return;

  const connectionId = workspace.issues_connection_id;
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ issues_connection_id: null }).where('id', '=', workspace.id).execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.issues_unset', payload: { by } },
    );
  });
}

// The workspace's own GitHub connection for its code (#688), to configure
// its App or its token without touching another workspace's: one it shares
// (a workspace made before, which took the default's) is split off — a new
// connection, empty, with its issues too when they were GitHub's on it. The
// default workspace keeps the import's connection (model/bootstrap.ts puts
// it back every hour): the workspaces still sharing it change with it.
export async function ownCodeConnection(db: Querier, by: string, slug?: string | null): Promise<string> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(slug ? `no hay un workspace ${slug}` : 'todavía no hay un workspace: ronin lo arma al importar el modelo');
  const current = workspace.code_connection_id;
  if (workspace.slug === WORKSPACE_SLUG) {
    if (!current) throw new Error('el workspace todavía no tiene su conexión de GitHub: ronin la arma al importar el modelo');
    return current;
  }
  if (current) {
    const others = await db.selectFrom('workspaces').select('id').where('code_connection_id', '=', current).where('id', '!=', workspace.id).executeTakeFirst();
    if (!others) return current;
  }
  return db.transaction().execute(async (trx) => {
    const { id } = await trx
      .insertInto('connections')
      .values({
        integration: 'github',
        name: `GitHub · ${workspace.name}`,
        roles: ['issues', 'code'],
        actor_profile: 'service_account',
        credential_kind: 'token',
        config: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('workspaces')
      .set({ code_connection_id: id, ...(current && workspace.issues_connection_id === current ? { issues_connection_id: id } : {}) })
      .where('id', '=', workspace.id)
      .execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId: id },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.code_own', payload: { by, from: current } },
    );
    return id;
  });
}
