import { sql } from 'kysely';
import { recordEvent } from '@domains/model/work/events.js';
import type { Querier } from '@domains/model/work/types.js';
import { connectionRow, missingWorkspace, workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { setDefaultAgent, setWorkspaceAgent } from './workspaces.js';

// The workspace's integrations that are its decision (#501, the plan of 15
// Nov): which one holds its issues. Never the import: someone chooses it.
// `slug`: the workspace (#501, workspaces); without one, the only one there is.
const SOURCE = 'integrations';

// "Usar GitHub Issues" (#501): the workspace's issues on its code
// connection, GitHub, by someone's explicit choice. In the events, with who.
export async function useGithubIssues(db: Querier, by: string, slug?: string | null): Promise<void> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(missingWorkspace(slug));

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
  if (!workspace) throw new Error(missingWorkspace(slug));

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

// "Usar JIRA" (#501): the workspace's issues on the JIRA project it chose
// (issues_scope.jira), by someone's explicit choice. In the events, with who.
export async function useJiraIssues(db: Querier, by: string, slug?: string | null): Promise<void> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(missingWorkspace(slug));

  const jira = (workspace.issues_scope as { jira?: { connectionId?: string; projectKey?: string } } | null)?.jira;
  if (!jira?.connectionId || !jira.projectKey) throw new Error('el workspace todavía no eligió un proyecto de JIRA');
  const row = await connectionRow(db, jira.connectionId);
  if (!row || row.integration !== 'jira') throw new Error('la conexión de JIRA del proyecto ya no está');

  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ issues_connection_id: row.id }).where('id', '=', workspace.id).execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId: row.id },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.issues_chosen', payload: { by, integration: 'jira', project: jira.projectKey } },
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
// with another workspace is split off — a new connection, empty, with its
// issues too when they were GitHub's on it. One it doesn't share is its
// own already, the installation's too (the first workspace's, #662).
export async function ownCodeConnection(db: Querier, by: string, slug?: string | null): Promise<string> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(missingWorkspace(slug));
  const current = workspace.code_connection_id;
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

// A Codex account as the workspace's agent (#921), by hand: its connection
// (one per account, made the first time) in the workspace, and its default.
// `codexHome`: where its `codex login` is; empty, CODEX_HOME's or ~/.codex.
export async function useCodexAgent(db: Querier, by: string, slug: string | null | undefined, opts: { account: string; codexHome?: string }): Promise<string> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(missingWorkspace(slug));
  if (!/^[\w.-]+$/.test(opts.account)) throw new Error('el nombre de la cuenta de Codex lleva letras, números, puntos o guiones');

  const config = { account: opts.account, codexHome: opts.codexHome ?? '' };
  const existing = await db
    .selectFrom('connections')
    .select('id')
    .where('integration', '=', 'codex')
    .where(sql`config->>'account'`, '=', opts.account)
    .executeTakeFirst();
  const id = existing
    ? (
        await db
          .updateTable('connections')
          .set({ config: JSON.stringify(config), disabled_at: null })
          .where('id', '=', existing.id)
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id
    : (
        await db
          .insertInto('connections')
          .values({
            integration: 'codex',
            name: `Codex · ${opts.account}`,
            roles: ['agent'],
            actor_profile: 'service_account',
            credential_kind: 'subscription',
            config: JSON.stringify(config),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
  await setWorkspaceAgent(db, workspace.slug, id, true, by);
  await setDefaultAgent(db, workspace.slug, id, by);

  return id;
}

// Back to a Claude account (#921): one the installation already has, as the
// workspace's agent and its default.
export async function useClaudeAgent(db: Querier, by: string, slug: string | null | undefined, account: string): Promise<string> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new Error(missingWorkspace(slug));

  const row = await db
    .selectFrom('connections')
    .select('id')
    .where('integration', '=', 'claude')
    .where(sql`config->>'account'`, '=', account)
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw new Error(`no hay una cuenta de Claude ${account}`);

  await setWorkspaceAgent(db, workspace.slug, row.id, true, by);
  await setDefaultAgent(db, workspace.slug, row.id, by);

  return row.id;
}
