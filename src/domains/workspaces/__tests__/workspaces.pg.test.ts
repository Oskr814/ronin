import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { readiness, setConnectionCredential, workspaceBySlug, workspacesReadiness } from '@platform/integrations/registry/credentials.js';
import type { GithubIssue, Snapshot } from '@domains/model/types.js';
import { useGithubIssues, useLinearIssues } from '../connections.js';
import { runModelImport } from '@domains/model/run.js';
import {
  addRepo,
  changeWorkspaceSlug,
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
  removeRepo,
  renameWorkspace,
  setWorkspaceAgent,
} from '../workspaces.js';
import { reposInDb } from '@platform/config/repos-store.js';
import { seedWorkspace } from '../testing.js';
import { setDb } from '@platform/db/db.js';
import { withTeam } from '@domains/access/team.js';

const KEY = 'clave-de-las-conexiones';

// The workspaces of an installation (#501, the plan of 15 Nov), against a
// real Postgres: the import makes the default one, and from there they're
// created, repos move between them, and each takes work on its own.
describe.skipIf(!TEST_DATABASE_URL)('the workspaces', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const repos: RepoEntry[] = [
    { productRepo: 'northwind/tienda', productRepoPath: '/repos/tienda', claudeConfigDir: '/claude/.claude-northwind' },
    { productRepo: 'contoso/contoso', productRepoPath: '/repos/contoso', claudeConfigDir: '/claude/.claude-contoso' },
  ];

  const issue = (repo: string, number: number): GithubIssue => ({
    number,
    title: `Issue ${number}`,
    url: `https://github.com/${repo}/issues/${number}`,
    body: '',
    state: 'OPEN',
    createdAt: '2026-11-10T10:00:00Z',
    updatedAt: '2026-11-10T10:00:00Z',
    closedAt: null,
    labels: ['ronin', 'ronin:issue-fix', 'ronin:in-progress'],
    assignees: ['ana'],
    comments: [],
  });

  const importRepo = (repo: string, at = '2026-11-15T10:00:00Z') =>
    runModelImport(db, {
      repo,
      repos,
      admins: ['carla'],
      roninLogin: 'ronin-bot',
      now: () => new Date(at),
      read: async () => ({ snapshot: { repo, issues: [issue(repo, 7)], prs: [] } satisfies Snapshot, calls: 1 }),
    });

  // A repo into another workspace (#713): taken out of its own, added there.
  const moveTo = async (repo: string, slug: string) => {
    await removeRepo(db, repo, 'carla');
    await addRepo(db, repo, slug, '/x', 'carla');
  };
  const workspaceOfRepo = async (repo: string) =>
    (
      await db
        .selectFrom('projects')
        .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
        .select('workspaces.slug')
        .where('projects.repo', '=', repo)
        .executeTakeFirstOrThrow()
    ).slug;

  beforeEach(async () => {
    for (const table of [
      'sync_cursors',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'requests',
      'tracker_items',
      'projects',
      'agent_grants',
      'workspace_agents',
      'workspace_members',
      'workspace_slug_aliases',
      'workspaces',
      'connections',
      'identity_accounts',
      'users',
      'repo_state',
      'portal_requests',
      'portal_users',
      'commands',
    ] as const)
      await db.deleteFrom(table).execute();

    // The first workspace, made by hand (#662), with both repos.
    await seedWorkspace(db, repos, { name: 'Acme' });
    await importRepo('northwind/tienda');
    await importRepo('contoso/contoso');
  });

  // #688: each workspace configures its own GitHub.
  it('creates one empty, with a GitHub of its own without a credential, and its issues still to choose', async () => {
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');

    const [base, created] = await listWorkspaces(db);

    expect(base).toMatchObject({ slug: 'default', repos: ['contoso/contoso', 'northwind/tienda'] });
    expect(created).toMatchObject({ slug: 'contoso', name: 'Contoso', repos: [], agents: [], issues: null });
    expect(created.code).not.toEqual(base.code);
    const own = await db
      .selectFrom('connections')
      .select(['integration', 'credential_sealed'])
      .where('name', '=', 'GitHub · Contoso')
      .executeTakeFirstOrThrow();
    expect(own).toEqual({ integration: 'github', credential_sealed: null });
  });

  it('refuses a bad or taken slug, and an empty name', async () => {
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');

    const errors = await Promise.all(
      [
        { name: 'Otro', slug: 'Con Espacios' },
        { name: 'Otro', slug: 'contoso' },
        { name: '  ', slug: 'otro' },
      ].map((input) => createWorkspace(db, input, 'carla').catch((error: Error) => error.message)),
    );

    expect(errors).toEqual([expect.stringContaining('minúsculas'), 'ya hay un workspace contoso', expect.stringContaining('nombre')]);
  });

  it('takes a repo out of one workspace and adds it to another, with its works (#713)', async () => {
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');
    const still = await addRepo(db, 'contoso/contoso', 'contoso', '/x', 'carla').catch((error: Error) => error.message);
    const here = await addRepo(db, 'northwind/tienda', 'default', '/x', 'carla').catch((error: Error) => error.message);
    await removeRepo(db, 'contoso/contoso', 'carla');

    const result = await addRepo(db, 'contoso/contoso', 'contoso', '/x', 'carla');

    const [base, contoso] = await listWorkspaces(db);
    const works = await db
      .selectFrom('works')
      .innerJoin('projects', 'projects.id', 'works.project_id')
      .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
      .select(['projects.repo', 'workspaces.slug'])
      .orderBy('projects.repo')
      .execute();
    const restored = await db.selectFrom('events').select('payload').where('kind', '=', 'project.restored').executeTakeFirstOrThrow();
    expect(still).toBe(`contoso/contoso ya está en ${base.name}: quítalo de allá primero`);
    expect(here).toBe('northwind/tienda ya está en este workspace');
    expect(result).toEqual({ back: true, path: '/repos/contoso' });
    expect([base.repos, contoso.repos]).toEqual([['northwind/tienda'], ['contoso/contoso']]);
    expect(contoso.agents).toEqual([]);
    expect(works).toEqual([
      { repo: 'contoso/contoso', slug: 'contoso' },
      { repo: 'northwind/tienda', slug: 'default' },
    ]);
    expect(restored.payload).toEqual({ by: 'carla', repo: 'contoso/contoso', from: 'default', to: 'contoso' });
  });

  it('keeps a moved repo, and an agent taken out, where they are on the next import', async () => {
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');
    await moveTo('contoso/contoso', 'contoso');
    const contosoAgent = (await db.selectFrom('connections').select('id').where('name', '=', 'Claude · contoso').executeTakeFirstOrThrow()).id;
    await setWorkspaceAgent(db, 'contoso', contosoAgent, true, 'carla');
    await setWorkspaceAgent(db, 'default', contosoAgent, false, 'carla');

    await importRepo('contoso/contoso', '2026-11-15T11:00:00Z');
    await importRepo('northwind/tienda', '2026-11-15T11:00:00Z');

    const [base] = await listWorkspaces(db);
    const works = await db.selectFrom('works').innerJoin('workspaces', 'workspaces.id', 'works.workspace_id').select('workspaces.slug').execute();
    expect(await workspaceOfRepo('contoso/contoso')).toBe('contoso');
    expect(base.agents.map((a) => a.name)).toEqual(['Claude · northwind']);
    expect(works.map((w) => w.slug).sort()).toEqual(['contoso', 'default']);
  });

  it('takes work in each workspace on its own: the issues are chosen per workspace', async () => {
    const [github] = await db.selectFrom('connections').select('id').where('integration', '=', 'github').execute();
    await setConnectionCredential(db, github.id, 'ghp_token', KEY, 'test');
    for (const c of await db.selectFrom('connections').select('id').where('integration', '=', 'claude').execute())
      await setConnectionCredential(db, c.id, 'sk-ant-oat-token', KEY, 'test');
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');
    await moveTo('contoso/contoso', 'contoso');
    const contosoAgent = (await db.selectFrom('connections').select('id').where('name', '=', 'Claude · contoso').executeTakeFirstOrThrow()).id;
    await setWorkspaceAgent(db, 'contoso', contosoAgent, true, 'carla');
    const own = await db.selectFrom('connections').select('id').where('name', '=', 'GitHub · Contoso').executeTakeFirstOrThrow();
    await setConnectionCredential(db, own.id, 'ghp_de_contoso', KEY, 'test');

    await useGithubIssues(db, 'carla', 'contoso');

    const states = await workspacesReadiness(db, KEY);
    expect(states.map(({ slug, ready, missing, repos }) => ({ slug, ready, missing, repos }))).toEqual([
      { slug: 'default', ready: false, missing: ['issues'], repos: ['northwind/tienda'] },
      { slug: 'contoso', ready: true, missing: [], repos: ['contoso/contoso'] },
    ]);
    expect(await readiness(db, KEY, 'contoso/contoso')).toEqual({ ready: true, missing: [] });
    expect((await readiness(db, KEY, 'northwind/tienda')).ready).toBe(false);
  });

  // #501, B6c: Linear's issues, once its key opens and the workspace chose its team.
  it("takes work with Linear's issues once the workspace chose its team, by someone's choice", async () => {
    const [github] = await db.selectFrom('connections').select('id').where('integration', '=', 'github').execute();
    await setConnectionCredential(db, github.id, 'ghp_token', KEY, 'test');
    for (const c of await db.selectFrom('connections').select('id').where('integration', '=', 'claude').execute())
      await setConnectionCredential(db, c.id, 'sk-ant-oat-token', KEY, 'test');
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const before = await useLinearIssues(db, 'carla').catch((error: Error) => error.message);
    await db
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ linear: { connectionId: linear, teamId: 't1', teamKey: 'ENG', teamName: 'Ingeniería' } }) })
      .where('slug', '=', 'default')
      .execute();

    await useLinearIssues(db, 'carla');
    const keyless = await readiness(db, KEY, 'northwind/tienda');
    await setConnectionCredential(db, linear, 'lin_api_juguete', KEY, 'test');

    expect(before).toMatch(/todavía no eligió un equipo de Linear/);
    expect(keyless).toEqual({ ready: false, missing: ['issues'] });
    expect(await readiness(db, KEY, 'northwind/tienda')).toEqual({ ready: true, missing: [] });
    const chosen = await db.selectFrom('events').select('payload').where('kind', '=', 'workspace.issues_chosen').executeTakeFirstOrThrow();
    expect(chosen.payload).toEqual({ by: 'carla', integration: 'linear', team: 'ENG' });
  });

  it('renames one, and deletes only an empty one, the first one too (#662)', async () => {
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');
    await renameWorkspace(db, 'default', 'Northwind', 'carla');
    await moveTo('contoso/contoso', 'contoso');

    const refused = await Promise.all(['default', 'contoso'].map((slug) => deleteWorkspace(db, slug, 'carla').catch((error: Error) => error.message)));
    await moveTo('contoso/contoso', 'default');
    await deleteWorkspace(db, 'contoso', 'carla');

    const names = (await listWorkspaces(db)).map((w) => w.name);
    expect(refused).toEqual([expect.stringContaining('tiene repositorios'), expect.stringContaining('tiene repositorios')]);
    expect(names).toEqual(['Northwind']);
  });

  it('adds a repo from Ajustes, takes one out keeping its history, and brings it back as it was (#662)', async () => {
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');

    const added = await addRepo(db, 'northwind/web', 'contoso', '/repos/northwind/web/repo', 'carla');
    const twice = await addRepo(db, 'northwind/web', 'contoso', '/x', 'carla').catch((error: Error) => error.message);
    await removeRepo(db, 'contoso/contoso', 'carla');
    const left = (await reposInDb(db))?.map((e) => e.productRepo);
    const listed = (await listWorkspaces(db)).map((w) => [w.slug, w.repos]);
    const back = await addRepo(db, 'contoso/contoso', 'contoso', '/otra', 'carla');
    const kinds = (await db.selectFrom('events').select('kind').where('kind', 'like', 'project.%').orderBy('id').execute()).map((e) => e.kind);

    expect(added).toEqual({ back: false, path: '/repos/northwind/web/repo' });
    expect(twice).toBe('northwind/web ya está en este workspace');
    expect(left).toEqual(['northwind/tienda', 'northwind/web']);
    expect(listed).toEqual([
      ['default', ['northwind/tienda']],
      ['contoso', ['northwind/web']],
    ]);
    expect(back).toEqual({ back: true, path: '/repos/contoso' });
    expect(kinds.slice(-3)).toEqual(['project.added', 'project.removed', 'project.restored']);
  });

  // #662: any workspace's slug changes; what was kept by it follows, and the old one still finds it.
  it('changes the slug, moves what was kept by it, and still finds the workspace by the old one', async () => {
    await db.insertInto('skill_instructions').values({ workspace: 'default', skill: '*', version: 1, text: 'En español.', by: 'carla' }).execute();
    await db
      .insertInto('team_settings')
      .values({ key: 'workspaceDefaults', value: JSON.stringify({ default: 'lectura' }) })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify({ default: 'lectura' }) }))
      .execute();

    const now = await changeWorkspaceSlug(db, 'default', 'acme', 'carla');
    const taken = await changeWorkspaceSlug(db, 'acme', 'bad slug', 'carla').catch((error: Error) => error.message);

    const [acme] = await listWorkspaces(db);
    expect(now).toBe('acme');
    expect(taken).toContain('minúsculas');
    expect(acme).toMatchObject({ slug: 'acme', aliases: ['default'] });
    expect((await workspaceBySlug(db, 'default'))?.slug).toBe('acme');
    expect(await db.selectFrom('skill_instructions').select('workspace').execute()).toEqual([{ workspace: 'acme' }]);
    expect((await db.selectFrom('team_settings').select('value').where('key', '=', 'workspaceDefaults').executeTakeFirstOrThrow()).value).toEqual({
      acme: 'lectura',
    });
    await db.deleteFrom('skill_instructions').execute();
    await db.deleteFrom('team_settings').execute();
  });

  it('never takes out the last repo', async () => {
    await removeRepo(db, 'contoso/contoso', 'carla');

    const refused = await removeRepo(db, 'northwind/tienda', 'carla').catch((error: Error) => error.message);

    expect(refused).toContain('único repositorio');
  });

  it("writes each one's role from the team in the base, also where the team was never loaded, as the runner (#663)", async () => {
    setDb(db);
    await withTeam((team) => {
      team.people['dana-ops'] = { role: 'admin' };
    });

    await runModelImport(db, {
      repo: 'northwind/tienda',
      repos,
      roninLogin: 'ronin-bot',
      now: () => new Date('2026-11-19T10:00:00Z'),
      read: async () => ({ snapshot: { repo: 'northwind/tienda', issues: [], prs: [] } satisfies Snapshot, calls: 1 }),
    });
    const role = await db
      .selectFrom('workspace_members')
      .innerJoin('identity_accounts', 'identity_accounts.user_id', 'workspace_members.user_id')
      .select('workspace_members.role')
      .where('identity_accounts.login', '=', 'dana-ops')
      .executeTakeFirst();
    setDb(null);

    expect(role?.role).toBe('admin');
  });
});
