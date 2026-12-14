import { sql } from 'kysely';
import { recordEvent } from '@domains/model/work/events.js';
import type { Querier } from '@domains/model/work/types.js';
import { missingWorkspace, workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import type { AgentLevels } from '@platform/db/schema.js';

// The workspaces of an installation (#501, the plan of 15 Nov): each one
// with its repos and its integrations by role, so one installation serves
// teams with different issue sources. The connections (the credentials)
// are the installation's: two workspaces can share one. None is special
// (#662): each one is created by hand, and any can be renamed or deleted.

const SOURCE = 'workspaces';

export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 422 = 422,
  ) {
    super(message);
  }
}

export interface WorkspaceView {
  slug: string;
  // The slugs it had before (#662), which still lead to it.
  aliases: string[];
  name: string;
  repos: string[];
  // `account`: the account it is (Claude's or Codex's, `integration`), for the dashboard to match its card.
  agents: Array<{ id: string; name: string; integration: string; account: string | null; default: boolean }>;
  // The model and effort of its runs (#713), the deep level's, and its fast
  // and normal levels' (#739); none: the general ones.
  agent: AgentLevels & { codex?: AgentLevels };
  issues: string | null;
  code: string | null;
}

export async function listWorkspaces(db: Querier): Promise<WorkspaceView[]> {
  const [workspaces, projects, agents, connections, aliases] = await Promise.all([
    db.selectFrom('workspaces').selectAll().orderBy('name').execute(),
    db.selectFrom('projects').select(['workspace_id', 'repo']).where('archived_at', 'is', null).orderBy('repo').execute(),
    db
      .selectFrom('workspace_agents')
      .innerJoin('connections', 'connections.id', 'workspace_agents.connection_id')
      .select([
        'workspace_agents.workspace_id',
        'connections.id',
        'connections.name',
        'connections.integration',
        sql<string | null>`connections.config->>'account'`.as('account'),
      ])
      .orderBy('connections.name')
      .execute(),
    db.selectFrom('connections').select(['id', 'name']).execute(),
    db.selectFrom('workspace_slug_aliases').select(['slug', 'workspace_id']).orderBy('slug').execute(),
  ]);
  const nameOf = (id: string | null) => (id ? (connections.find((c) => c.id === id)?.name ?? null) : null);

  return workspaces.map((w) => ({
    slug: w.slug,
    aliases: aliases.filter((a) => a.workspace_id === w.id).map((a) => a.slug),
    name: w.name,
    repos: projects.filter((p) => p.workspace_id === w.id).map((p) => p.repo),
    agents: agents
      .filter((a) => a.workspace_id === w.id)
      .map((a) => ({ id: a.id, name: a.name, integration: a.integration, account: a.account, default: a.id === w.default_agent_connection_id })),
    agent: w.agent ?? {},
    issues: nameOf(w.issues_connection_id),
    code: nameOf(w.code_connection_id),
  }));
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const BAD_SLUG = 'el slug va en minúsculas, números y guiones, de 2 a 40 caracteres';

// Taken by a workspace now; one that only had it before doesn't count.
const slugTaken = async (db: Querier, slug: string) => Boolean(await db.selectFrom('workspaces').select('id').where('slug', '=', slug).executeTakeFirst());

const cleanName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : '';
  if (!value || value.length > 80) throw new WorkspaceError('el nombre va de 1 a 80 caracteres');
  return value;
};

const need = async (db: Querier, slug: string) => {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new WorkspaceError(missingWorkspace(slug), 404);
  return workspace;
};

// A new workspace, empty: its own GitHub connection without a credential
// (#688), to give it its App or its token; its issues are chosen by hand,
// as always. Its agents are chosen in its page.
//
// The first one of an installation (#662) takes the installation's GitHub
// instead, the one with ronin's token (the dev's in personal mode), and
// every Claude account as its agents, `defaultAgent`'s the default: what
// the import's workspace had before workspaces were made by hand.
export async function createWorkspace(db: Querier, input: { name: unknown; slug: unknown }, by: string, opts: { defaultAgent?: string } = {}): Promise<void> {
  const name = cleanName(input.name);
  const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
  if (!SLUG.test(slug)) throw new WorkspaceError(BAD_SLUG);
  if (await slugTaken(db, slug)) throw new WorkspaceError(`ya hay un workspace ${slug}`, 409);

  await db.transaction().execute(async (trx) => {
    // A slug another workspace had before is free to take: it stops pointing there.
    await trx.deleteFrom('workspace_slug_aliases').where('slug', '=', slug).execute();
    const first = !(await trx.selectFrom('workspaces').select('id').executeTakeFirst());
    const installation = first
      ? await trx
          .selectFrom('connections')
          .select('id')
          .where('integration', '=', 'github')
          .where(sql<string>`config->>'importKey'`, '=', 'github')
          .where('disabled_at', 'is', null)
          .executeTakeFirst()
      : undefined;
    // Its own GitHub, empty (#688): its App or its token are chosen in its page.
    const code =
      installation ??
      (await trx
        .insertInto('connections')
        .values({
          integration: 'github',
          name: `GitHub · ${name}`,
          roles: ['issues', 'code'],
          actor_profile: 'service_account',
          credential_kind: 'token',
          config: '{}',
        })
        .returning('id')
        .executeTakeFirstOrThrow());
    const agents = first
      ? await trx
          .selectFrom('connections')
          .select(['id', sql<string>`config->>'account'`.as('account')])
          .where('integration', '=', 'claude')
          .where('disabled_at', 'is', null)
          .orderBy('id')
          .execute()
      : [];
    const defaultAgent = agents.find((a) => a.account === (opts.defaultAgent ?? 'default'))?.id ?? null;
    const { id } = await trx
      .insertInto('workspaces')
      .values({ slug, name, code_connection_id: code.id, default_agent_connection_id: defaultAgent, issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const agent of agents) await trx.insertInto('workspace_agents').values({ workspace_id: id, connection_id: agent.id }).execute();
    await recordEvent(trx, { source: SOURCE }, { entity: { type: 'workspace', id }, kind: 'workspace.created', payload: { by, slug, name } });
  });
}

export async function renameWorkspace(db: Querier, slug: string, name: unknown, by: string): Promise<void> {
  const workspace = await need(db, slug);
  const next = cleanName(name);
  if (next === workspace.name) return;

  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ name: next }).where('id', '=', workspace.id).execute();
    await recordEvent(
      trx,
      { source: SOURCE },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.renamed', payload: { by, from: workspace.name, to: next } },
    );
  });
}

// A new slug (#662): any workspace's can change. What was kept by its slug
// moves with it (the roles of the team in it and its default role, its
// skills' instructions, the improvements proposed for it), and the old one
// stays as an alias: a link or a call with it still finds the workspace.
// Returns the slug it has now.
export async function changeWorkspaceSlug(db: Querier, slug: string, next: unknown, by: string): Promise<string> {
  const workspace = await need(db, slug);
  const to = typeof next === 'string' ? next.trim() : '';
  if (!SLUG.test(to)) throw new WorkspaceError(BAD_SLUG);
  const from = workspace.slug;
  if (to === from) return from;
  if (await slugTaken(db, to)) throw new WorkspaceError(`ya hay un workspace ${to}`, 409);

  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ slug: to }).where('id', '=', workspace.id).execute();
    await trx.deleteFrom('workspace_slug_aliases').where('slug', '=', to).execute();
    await trx
      .insertInto('workspace_slug_aliases')
      .values({ slug: from, workspace_id: workspace.id })
      .onConflict((oc) => oc.column('slug').doUpdateSet({ workspace_id: workspace.id }))
      .execute();
    await trx.updateTable('skill_instructions').set({ workspace: to }).where('workspace', '=', from).execute();
    await trx.updateTable('improvement_proposals').set({ workspace: to }).where('workspace', '=', from).execute();
    // The team's roles by workspace (#713), keyed by slug.
    await trx
      .updateTable('team_members')
      .set({ workspaces: sql`(workspaces - ${from}) || jsonb_build_object(${to}::text, workspaces -> ${from})` })
      .where(sql<boolean>`workspaces ? ${from}`)
      .execute();
    await trx
      .updateTable('team_settings')
      .set({ value: sql`(value - ${from}) || jsonb_build_object(${to}::text, value -> ${from})` })
      .where('key', '=', 'workspaceDefaults')
      .where(sql<boolean>`value ? ${from}`)
      .execute();
    await recordEvent(trx, { source: SOURCE }, { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.slug_changed', payload: { by, from, to } });
  });

  return to;
}

// Only an empty one: its repos go elsewhere first.
export async function deleteWorkspace(db: Querier, slug: string, by: string): Promise<void> {
  const workspace = await need(db, slug);
  const [projects, works, requests, items] = await Promise.all(
    (['projects', 'works', 'requests', 'tracker_items'] as const).map(async (table) =>
      Number(
        (
          await db
            .selectFrom(table)
            .select((eb) => eb.fn.countAll().as('n'))
            .where('workspace_id', '=', workspace.id)
            // A repo taken out of ronin isn't one of its repos; its works, if it had any, still count below.
            .$if(table === 'projects', (q) => q.where(sql.ref('archived_at'), 'is', null))
            .executeTakeFirstOrThrow()
        ).n,
      ),
    ),
  );
  if (projects) throw new WorkspaceError('tiene repositorios: quítalos antes de borrarlo', 409);
  if (works || requests || items) throw new WorkspaceError('tiene trabajos o pedidos de antes: no se borra, para no perderlos', 409);

  // The repos taken out of ronin from here go with it (#662): there's no
  // other workspace that is everyone's to keep them. One with pull
  // requests of before keeps it, so its history isn't lost.
  const kept = await db
    .selectFrom('projects')
    .innerJoin('changes', 'changes.project_id', 'projects.id')
    .select('projects.repo')
    .where('projects.workspace_id', '=', workspace.id)
    .executeTakeFirst();
  if (kept) throw new WorkspaceError(`${kept.repo}, que se quitó de ronin, tiene pull requests de antes: no se borra, para no perderlos`, 409);

  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('projects').where('workspace_id', '=', workspace.id).execute();
    for (const table of ['workspace_agents', 'workspace_members', 'agent_grants'] as const)
      await trx.deleteFrom(table).where('workspace_id', '=', workspace.id).execute();
    await trx.deleteFrom('workspaces').where('id', '=', workspace.id).execute();
    await recordEvent(trx, { source: SOURCE }, { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.deleted', payload: { by, slug } });
  });
}

async function addAgent(trx: Querier, workspaceId: string, connectionId: string, by: string): Promise<boolean> {
  const added = await trx
    .insertInto('workspace_agents')
    .values({ workspace_id: workspaceId, connection_id: connectionId })
    .onConflict((oc) => oc.columns(['workspace_id', 'connection_id']).doNothing())
    .returning('connection_id')
    .executeTakeFirst();
  if (!added) return false;

  await trx
    .updateTable('workspaces')
    .set({ default_agent_connection_id: connectionId })
    .where('id', '=', workspaceId)
    .where('default_agent_connection_id', 'is', null)
    .execute();
  await recordEvent(trx, { source: SOURCE, connectionId }, { entity: { type: 'workspace', id: workspaceId }, kind: 'workspace.agent_added', payload: { by } });
  return true;
}

// Which of its agents runs a workspace's tasks (#713): one it has.
export async function setDefaultAgent(db: Querier, slug: string, connectionId: string, by: string): Promise<boolean> {
  const workspace = await need(db, slug);
  const has = await db
    .selectFrom('workspace_agents')
    .select('connection_id')
    .where('workspace_id', '=', workspace.id)
    .where('connection_id', '=', connectionId)
    .executeTakeFirst();
  if (!has) throw new WorkspaceError('ese agente no está en el workspace', 404);
  const current = (await db.selectFrom('workspaces').select('default_agent_connection_id').where('id', '=', workspace.id).executeTakeFirstOrThrow())
    .default_agent_connection_id;
  if (current === connectionId) return false;
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('workspaces').set({ default_agent_connection_id: connectionId }).where('id', '=', workspace.id).execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.agent_default', payload: { by } },
    );
  });
  return true;
}

// The model and effort of a workspace's runs (#713); null takes one back to
// the general. `kind`: the agent they're for (#1019): Claude's at the top,
// Codex's under `codex`, each in its own models, so changing the default
// agent doesn't hand one the other's.
export async function setWorkspaceAgentSettings(
  db: Querier,
  slug: string,
  change: { model?: string | null; effort?: string | null; tiers?: Partial<Record<'fast' | 'normal', { model?: string | null; effort?: string | null }>> },
  by: string,
  kind: 'claude' | 'codex' = 'claude',
): Promise<{ before: AgentLevels; after: AgentLevels }> {
  const workspace = await need(db, slug);
  const stored = (await db.selectFrom('workspaces').select('agent').where('id', '=', workspace.id).executeTakeFirstOrThrow()).agent ?? {};
  const { codex, ...claude } = stored;
  const before: AgentLevels = (kind === 'codex' ? codex : claude) ?? {};
  const after: AgentLevels = { ...before, ...(before.tiers ? { tiers: { ...before.tiers } } : {}) };
  for (const key of ['model', 'effort'] as const) {
    if (change[key] === undefined) continue;
    if (change[key] === null) delete after[key];
    else after[key] = change[key];
  }
  for (const [tier, choice] of Object.entries(change.tiers ?? {}) as Array<['fast' | 'normal', { model?: string | null; effort?: string | null }]>) {
    const now = { ...(after.tiers?.[tier] ?? {}) };
    for (const key of ['model', 'effort'] as const) {
      if (choice[key] === undefined) continue;
      if (choice[key] === null) delete now[key];
      else now[key] = choice[key];
    }
    const tiers = { ...(after.tiers ?? {}) };
    if (Object.keys(now).length) tiers[tier] = now;
    else delete tiers[tier];
    if (Object.keys(tiers).length) after.tiers = tiers;
    else delete after.tiers;
  }
  const codexAfter = kind === 'codex' ? after : codex;
  const saved = { ...(kind === 'codex' ? claude : after), ...(codexAfter && Object.keys(codexAfter).length ? { codex: codexAfter } : {}) };
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('workspaces')
      .set({ agent: JSON.stringify(saved) })
      .where('id', '=', workspace.id)
      .execute();
    await recordEvent(
      trx,
      { source: SOURCE },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.agent_settings', payload: { by, ...saved } },
    );
  });
  return { before, after };
}

// An agent of the installation in or out of a workspace. Out, it stops being
// its default; another of its agents takes that place, if there is one.
export async function setWorkspaceAgent(db: Querier, slug: string, connectionId: string, on: boolean, by: string): Promise<boolean> {
  const workspace = await need(db, slug);
  const connection = await db.selectFrom('connections').select(['id', 'roles']).where('id', '=', connectionId).executeTakeFirst();
  if (!connection?.roles.includes('agent')) throw new WorkspaceError('esa conexión no es un agente', 404);

  return db.transaction().execute(async (trx) => {
    if (on) return addAgent(trx, workspace.id, connection.id, by);

    const removed = await trx
      .deleteFrom('workspace_agents')
      .where('workspace_id', '=', workspace.id)
      .where('connection_id', '=', connection.id)
      .returning('connection_id')
      .executeTakeFirst();
    if (!removed) return false;

    const next = await trx
      .selectFrom('workspace_agents')
      .select('connection_id')
      .where('workspace_id', '=', workspace.id)
      .orderBy('connection_id')
      .executeTakeFirst();
    await trx
      .updateTable('workspaces')
      .set({ default_agent_connection_id: next?.connection_id ?? null })
      .where('id', '=', workspace.id)
      .where('default_agent_connection_id', '=', connection.id)
      .execute();
    await recordEvent(
      trx,
      { source: SOURCE, connectionId: connection.id },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.agent_removed', payload: { by } },
    );
    return true;
  });
}

// A repo added from Ajustes (#662): its project in the workspace, with the
// least an entry has (the repo and where its clone goes; the rest is set
// in its page). A repo is in one workspace only (#713): one still in
// another has to be taken out there first. One taken out before comes back
// as it was, in this workspace, with its works and requests.
export async function addRepo(db: Querier, repo: string, slug: string, path: string, by: string): Promise<{ back: boolean; path: string }> {
  const target = await need(db, slug);
  const project = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select(['projects.id', 'projects.archived_at', 'projects.config', 'projects.workspace_id', 'workspaces.name', 'workspaces.slug'])
    .where('projects.repo', '=', repo)
    .executeTakeFirst();
  if (project && !project.archived_at)
    throw new WorkspaceError(
      project.workspace_id === target.id ? `${repo} ya está en este workspace` : `${repo} ya está en ${project.name}: quítalo de allá primero`,
      409,
    );
  return db.transaction().execute(async (trx) => {
    if (project) {
      await trx.updateTable('projects').set({ archived_at: null, workspace_id: target.id }).where('id', '=', project.id).execute();
      if (project.workspace_id !== target.id)
        for (const table of ['works', 'requests'] as const)
          await trx.updateTable(table).set({ workspace_id: target.id }).where('project_id', '=', project.id).execute();
      await recordEvent(
        trx,
        { source: SOURCE },
        { entity: { type: 'project', id: project.id }, kind: 'project.restored', payload: { by, repo, from: project.slug, to: slug } },
      );
      return { back: true, path: String(project.config.productRepoPath ?? path) };
    }
    const { id } = await trx
      .insertInto('projects')
      .values({ workspace_id: target.id, repo, config: JSON.stringify({ productRepo: repo, productRepoPath: path }) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await recordEvent(trx, { source: SOURCE }, { entity: { type: 'project', id }, kind: 'project.added', payload: { by, repo, workspace: slug } });
    return { back: false, path };
  });
}

// Taken out of ronin (#662): its project stays, with its works and their
// history, and ronin no longer works on it. Never the last one.
export async function removeRepo(db: Querier, repo: string, by: string): Promise<void> {
  const project = await db.selectFrom('projects').select(['id']).where('repo', '=', repo).where('archived_at', 'is', null).executeTakeFirst();
  if (!project) throw new WorkspaceError(`${repo} no está en ronin`, 404);
  const left = Number(
    (
      await db
        .selectFrom('projects')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('archived_at', 'is', null)
        .executeTakeFirstOrThrow()
    ).n,
  );
  if (left <= 1) throw new WorkspaceError('es el único repositorio de ronin: agrega otro antes de quitarlo', 409);
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('projects').set({ archived_at: new Date().toISOString() }).where('id', '=', project.id).execute();
    await recordEvent(trx, { source: SOURCE }, { entity: { type: 'project', id: project.id }, kind: 'project.removed', payload: { by, repo } });
  });
}
