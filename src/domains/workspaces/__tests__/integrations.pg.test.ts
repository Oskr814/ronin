import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { watchGithubToken } from '@platform/integrations/registry/boot.js';
import { codeCredential, openCredential, setConnectionCredential } from '@platform/integrations/registry/credentials.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';

// The slug of the workspace these tests make (#662: none is special).
const WORKSPACE_SLUG = 'default';

const at = vi.hoisted(() => ({
  db: null as unknown,
  log: [] as Array<{ what: string; from: string; to: string }>,
  github: { status: 200, login: 'ronin-bot' } as { status: number; login: string; scopes?: string },
  team: {} as Record<string, object>,
}));
vi.mock('@domains/access/team.js', async (original) => ({ ...(await original<object>()), readTeam: async () => ({ people: at.team }) }));
// A repo added here isn't cloned.
vi.mock('@platform/git/clone.js', () => ({ cloneIfMissing: async () => 'there' }));
// Nor is its main branch read (#1437, repo-branch.pg.test.ts).
vi.mock('../repo-branch.js', async (original) => ({
  ...(await original<object>()),
  branchForNewRepo: async () => ({ branch: null, main: null, chosen: false }),
}));
// Nor are an account's models asked when it's connected (#1019).
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: () => undefined }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
vi.mock('@platform/integrations/github/rest.js', () => ({
  githubFetch: async () =>
    new Response(JSON.stringify({ login: at.github.login }), {
      status: at.github.status,
      headers: {
        ...(at.github.scopes === undefined ? {} : { 'x-oauth-scopes': at.github.scopes }),
        'x-ratelimit-remaining': '4900',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-reset': '4102444800',
      },
    }),
}));

const { accountName } = await import('@platform/claude/claude-usage.js');
const { prepareInstallation } = await import('@domains/model/installation.js');
const { chooseGithubIssues, integrationsView, removeCodeCredential, removeIssues, roninIsPerson, setCodeToken } = await import('../integrations.js');
const { addRepoTo, addWorkspace, connectWorkspaceClaude, removeRepoFrom, removeWorkspace, removeWorkspaceClaude, workspaceAgent, workspacesView } =
  await import('../manage.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string; mode: string; githubToken: string };

// Ajustes → Workspaces (#501), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('Ajustes → Workspaces', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let github: string;
  const saved = { key: mutable.connectionsKey, mode: mutable.mode, token: mutable.githubToken, env: process.env.RONIN_GITHUB_TOKEN, gh: process.env.GH_TOKEN };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'works', 'requests', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    at.log.length = 0;
    at.github = { status: 200, login: 'ronin-bot' };
    at.team = {};
    Object.assign(mutable, { connectionsKey: KEY, mode: 'team' });
    github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', credential_kind: 'token', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: WORKSPACE_SLUG, name: 'ronin', code_connection_id: github, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: 'acme/tienda', config: '{}' }).execute();
    await setConnectionCredential(db, github, 'ghp_viejo', KEY, 'test');
  });

  afterEach(() => {
    Object.assign(mutable, { connectionsKey: saved.key, mode: saved.mode, githubToken: saved.token });
    process.env.RONIN_GITHUB_TOKEN = saved.env;
    process.env.GH_TOKEN = saved.gh;
  });

  it('says what each role has and what is missing, with the token answering and its quota', async () => {
    const view = (await integrationsView()) as Record<string, unknown>;

    expect(view).toMatchObject({
      db: true,
      ready: false,
      missing: ['issues', 'agent'],
      code: { name: 'GitHub', credential: true, github: { ok: true, login: 'ronin-bot', rate: { remaining: 4900, limit: 5000 } }, repos: ['acme/tienda'] },
      issues: null,
      options: { github: true },
    });
    expect(JSON.stringify(view)).not.toContain('ghp_viejo');
  });

  // #1438: a classic token needs its scope; a fine-grained one has none, and can't read the checks.
  it('refuses a classic token without the repo scope, and says which one is fine-grained', async () => {
    at.github = { status: 200, login: 'ronin-bot', scopes: 'public_repo, workflow' };
    await expect(setCodeToken('ana-dev', { token: 'ghp_corto' })).rejects.toThrow('al token le falta el scope repo');
    at.github = { status: 200, login: 'ronin-bot', scopes: 'repo, workflow' };

    const classic = (await setCodeToken('ana-dev', { token: 'ghp_entero' })) as { code: { github: object } };
    at.github = { status: 200, login: 'ronin-bot' };
    const fine = (await setCodeToken('ana-dev', { token: 'github_pat_uno' })) as { code: { github: object } };

    expect(classic.code.github).not.toHaveProperty('fineGrained');
    expect(fine.code.github).toMatchObject({ ok: true, fineGrained: true });
  });

  it('chooses GitHub Issues and stops using it, each in the events and the Registro with who', async () => {
    const chosen = (await chooseGithubIssues('ana-dev')) as { issues: unknown; missing: string[] };
    const stopped = (await removeIssues('ana-dev')) as { issues: unknown; missing: string[] };

    const events = await db.selectFrom('events').select(['kind', 'payload']).where('entity_type', '=', 'workspace').orderBy('id').execute();
    expect(chosen).toMatchObject({ issues: { integration: 'github', sameAsCode: true }, missing: ['agent'] });
    expect(stopped).toMatchObject({ issues: null, missing: ['issues', 'agent'] });
    expect(events).toEqual([
      { kind: 'workspace.issues_chosen', payload: { by: 'ana-dev', integration: 'github' } },
      { kind: 'workspace.issues_unset', payload: { by: 'ana-dev' } },
    ]);
    expect(at.log).toEqual([
      { what: 'Integraciones · issues', from: 'sin elegir', to: 'GitHub Issues' },
      { what: 'Integraciones · issues', from: 'GitHub Issues', to: 'sin elegir' },
    ]);
  });

  it('keeps another GitHub token only if GitHub answers it, and uses it from then on', async () => {
    at.github = { status: 401, login: '' };
    await expect(setCodeToken('ana-dev', { token: 'ghp_malo' })).rejects.toThrow('GitHub no reconoce el token');
    at.github = { status: 200, login: 'ronin-bot' };

    await setCodeToken('ana-dev', { token: ' ghp_nuevo ' });

    expect(await codeCredential(db, KEY)).toBe('ghp_nuevo');
    expect([mutable.githubToken, process.env.GH_TOKEN]).toEqual(['ghp_nuevo', 'ghp_nuevo']);
    expect(at.log).toEqual([{ what: 'Integraciones · código · token', from: 'guardado', to: 'otro, de ronin-bot' }]);
    expect(JSON.stringify(at.log)).not.toContain('ghp_');
  });

  // The registry keeps each connection's adapter, with its token, for the life of the process.
  describe('with the code adapter already built', () => {
    let sent: string[];

    // The token the connection's adapter calls GitHub with now.
    const tokenInUse = async () => {
      const code = await resolveIntegration(github, 'code');
      await code.getChange(code.changeRef({ repo: 'acme/tienda' }, 1)).catch(() => null);
      return sent.at(-1);
    };

    beforeEach(() => {
      sent = [];
      vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
        sent.push(new Headers(init?.headers).get('authorization') ?? '');
        return Response.json({ id: 7, login: 'ronin-bot' });
      });
    });

    afterEach(() => vi.unstubAllGlobals());

    it('reads GitHub with the new token as soon as it is saved, and with none once it is removed', async () => {
      const before = await tokenInUse();

      await setCodeToken('ana-dev', { token: 'ghp_nuevo' });
      const after = await tokenInUse();
      await removeCodeCredential('ana-dev');

      expect(before).toContain('ghp_viejo');
      expect(after).toContain('ghp_nuevo');
      await expect(resolveIntegration(github, 'code')).rejects.toMatchObject({ code: 'unauthorized' });
    });

    it('takes a token another process saved, when it looks again', async () => {
      const before = await tokenInUse();
      await setConnectionCredential(db, github, 'ghp_de_otro_proceso', KEY, 'test');

      const stop = watchGithubToken(db, 20);

      try {
        await vi.waitFor(async () => expect(await tokenInUse()).toContain('ghp_de_otro_proceso'), { timeout: 5_000 });
      } finally {
        stop();
      }
      expect(before).toContain('ghp_viejo');
    });
  });

  // #617: with more than one person, ronin's identity is its App or a service account, never a person's.
  it("says what ronin's identity on GitHub is, and refuses a team person's token as it", async () => {
    at.team = { ana: { role: 'admin' } };
    at.github = { status: 200, login: 'Ana' };

    const refused = setCodeToken('jefa', { token: 'ghp_de_ana' });

    await expect(refused).rejects.toThrow('la cuenta de una persona del equipo (ana)');
    expect(await codeCredential(db, KEY)).not.toBe('ghp_de_ana');
    at.github = { status: 200, login: 'ronin-bot' };
    await setCodeToken('jefa', { token: 'ghp_de_ronin' });
    const view = (await integrationsView()) as { code: { identity: unknown } };
    expect(view.code.identity).toEqual({ kind: 'service', login: 'ronin-bot' });
  });

  // An account of the team set in `.env`: what that person writes isn't marked as ronin's.
  it("tells a person's account from a bot's", async () => {
    // Arrange
    at.team = { ana: { role: 'admin' } };

    // Act
    const [ana, bot, app] = await Promise.all([roninIsPerson(db, 'Ana'), roninIsPerson(db, 'ronin-bot'), roninIsPerson(db, 'ronin[bot]')]);

    // Assert
    expect([ana, bot, app]).toEqual([true, false, false]);
  });

  // #610: neither App nor token, to choose again; nothing brings the old one back.
  it('takes the code connection back to nothing, and the old token goes for good', async () => {
    await db
      .updateTable('connections')
      .set({ config: JSON.stringify({ tokenEnv: 'RONIN_GITHUB_TOKEN' }) })
      .where('id', '=', github)
      .execute();
    await setCodeToken('jefa', { token: 'ghp_de_ronin' });

    await removeCodeCredential('jefa');

    const row = await db
      .selectFrom('connections')
      .select(['credential_sealed', 'credential_kind', 'config'])
      .where('id', '=', github)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ credential_sealed: null, credential_kind: 'token', config: {} });
    expect(await codeCredential(db, KEY)).toBeNull();
    expect(mutable.githubToken).toBe('');
    expect(at.log.at(-1)).toEqual({ what: 'Integraciones · código', from: 'un token', to: 'sin credencial' });
    await expect(removeCodeCredential('jefa')).rejects.toThrow('ya no tiene ni App ni token');
  });

  // #688: configuring a workspace's GitHub touches no other's.
  it("gives a workspace that shared the default's GitHub one of its own when it's configured, and leaves the default's as it was", async () => {
    const shared = (await db.selectFrom('connections').select('id').where('id', '=', github).executeTakeFirstOrThrow()).id;
    await db
      .insertInto('workspaces')
      .values({ slug: 'contoso', name: 'Contoso', code_connection_id: shared, issues_connection_id: shared, issues_scope: '{}' })
      .execute();
    at.github = { status: 200, login: 'ronin-contoso' };

    await setCodeToken('jefa', { token: 'ghp_de_contoso' }, 'contoso');

    const contoso = await db
      .selectFrom('workspaces')
      .select(['code_connection_id', 'issues_connection_id'])
      .where('slug', '=', 'contoso')
      .executeTakeFirstOrThrow();
    const own = await db.selectFrom('connections').select(['name', 'config']).where('id', '=', contoso.code_connection_id!).executeTakeFirstOrThrow();
    expect(contoso.code_connection_id).not.toBe(shared);
    expect(contoso.issues_connection_id).toBe(contoso.code_connection_id);
    expect(own).toEqual({ name: 'GitHub · Contoso', config: { login: 'ronin-contoso' } });
    expect(await codeCredential(db, KEY)).toBe('ghp_viejo');
    expect(mutable.githubToken).not.toBe('ghp_de_contoso');
  });

  it("takes a workspace off the default's GitHub when it's taken away there, without touching the default's", async () => {
    await db.insertInto('workspaces').values({ slug: 'contoso', name: 'Contoso', code_connection_id: github, issues_scope: '{}' }).execute();

    const view = (await removeCodeCredential('jefa', 'contoso')) as { code: { credential: boolean; shared: boolean } };

    expect(view.code).toMatchObject({ credential: false, shared: false });
    expect(await codeCredential(db, KEY)).toBe('ghp_viejo');
  });

  it("changes the default workspace's GitHub in place: the import keeps it as the installation's", async () => {
    await setCodeToken('jefa', { token: 'ghp_nuevo' });

    const base = await db.selectFrom('workspaces').select('code_connection_id').where('slug', '=', WORKSPACE_SLUG).executeTakeFirstOrThrow();
    expect(base.code_connection_id).toBe(github);
    expect(await codeCredential(db, KEY)).toBe('ghp_nuevo');
  });

  // #501, workspaces: each one chooses its issues, and the Registro says which.
  it("chooses the issues of one workspace, and leaves the default's as they were", async () => {
    await addWorkspace('ana-dev', { name: 'Contoso', slug: 'contoso' });
    await db
      .insertInto('projects')
      .values({
        workspace_id: (await db.selectFrom('workspaces').select('id').where('slug', '=', 'contoso').executeTakeFirstOrThrow()).id,
        repo: 'contoso/contoso',
        config: '{}',
      })
      .execute();

    const contoso = (await chooseGithubIssues('ana-dev', 'contoso')) as Record<string, unknown>;
    const base = (await integrationsView('default')) as Record<string, unknown>;

    expect(contoso).toMatchObject({ workspace: { slug: 'contoso', name: 'Contoso' }, issues: { integration: 'github' }, code: { repos: ['contoso/contoso'] } });
    expect(base).toMatchObject({ workspace: { slug: 'default' }, issues: null, workspaces: [{ slug: 'default' }, { slug: 'contoso' }] });
    expect(at.log.at(-1)).toEqual({ what: 'Integraciones · Contoso · issues', from: 'sin elegir', to: 'GitHub Issues' });
    await expect(integrationsView('otro')).rejects.toThrow('no hay un workspace otro');
  });

  it('creates a workspace, adds a repo to it, and deletes it once the repo is taken out, each in the Registro', async () => {
    await addWorkspace('ana-dev', { name: 'Contoso', slug: 'contoso' });

    const added = (await addRepoTo('ana-dev', 'contoso', { repo: 'acme/web', path: '/srv/repos/web' })) as {
      workspaces: Array<{ slug: string; repos: string[] }>;
    };
    await expect(addRepoTo('ana-dev', 'default', { repo: 'acme/web', path: '/srv/repos/web' })).rejects.toThrow('ya está en Contoso: quítalo de allá primero');
    await expect(removeWorkspace('ana-dev', 'contoso')).rejects.toThrow('tiene repositorios');
    await removeRepoFrom('ana-dev', { repo: 'acme/web' });
    await removeWorkspace('ana-dev', 'contoso');

    expect(added.workspaces.map((w) => [w.slug, w.repos])).toEqual([
      ['contoso', ['acme/web']],
      ['default', ['acme/tienda']],
    ]);
    expect(((await workspacesView()) as { workspaces: unknown[] }).workspaces).toHaveLength(1);
    expect(at.log.map((l) => l.what)).toEqual(['Workspaces · Contoso', 'Workspaces · acme/web', 'Workspaces · acme/web', 'Workspaces · Contoso']);
  });

  // #713: a workspace's agent runs its repos' tasks.
  it('chooses which of its agents runs its tasks, in the Registro', async () => {
    const agent = async (account: string) =>
      (
        await db
          .insertInto('connections')
          .values({
            integration: 'claude',
            name: `Claude · ${account}`,
            roles: ['agent'],
            credential_kind: 'subscription',
            credential_sealed: 'sellada',
            config: JSON.stringify({ account }),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const [uno, dos] = [await agent('uno'), await agent('dos')];
    await workspaceAgent('ana-dev', 'default', { connection: uno, on: true });
    await workspaceAgent('ana-dev', 'default', { connection: dos, on: true });

    await workspaceAgent('ana-dev', 'default', { connection: dos, default: true });
    const view = (await workspacesView()) as { workspaces: Array<{ agents: Array<{ name: string; default: boolean }> }> };

    expect(view.workspaces[0].agents.map((a) => [a.name, a.default])).toEqual([
      ['Claude · dos', true],
      ['Claude · uno', false],
    ]);
    expect(at.log.at(-1)).toMatchObject({ what: 'Workspaces · default · agente por defecto', to: 'Claude · dos' });
  });

  it("takes the installation's Claude account, never connected, when a workspace without one connects Claude", async () => {
    // Arrange
    const account = accountName(config.claudeConfigDir ?? '');
    await db.deleteFrom('workspace_agents').execute();
    await db.updateTable('workspaces').set({ default_agent_connection_id: null }).execute();
    await db.deleteFrom('connections').where('integration', '=', 'claude').execute();
    await prepareInstallation(db);

    // Act
    await connectWorkspaceClaude('ana-dev', 'default', { token: 'sk-ant-oat01-de-prueba' });

    // Assert
    const { workspaces } = (await workspacesView()) as { workspaces: Array<{ slug: string; agents: unknown[] }> };
    expect(workspaces.find((w) => w.slug === 'default')!.agents).toMatchObject([{ account, default: true }]);
  });

  // #713: a workspace's Claude is its token, into the account that runs its tasks or a new one.
  it("connects a workspace's Claude by its token, refuses a second, and takes it out", async () => {
    await addWorkspace('ana-dev', { name: 'Contoso', slug: 'contoso' });
    const TOKEN = 'sk-ant-oat01-de-contoso';

    await connectWorkspaceClaude('ana-dev', 'contoso', { token: TOKEN });
    const refused = await connectWorkspaceClaude('ana-dev', 'contoso', { token: 'sk-ant-oat01-otro' }).catch((error: Error) => error.message);
    const row = await db.selectFrom('connections').select(['id', 'config', 'credential_sealed']).where('integration', '=', 'claude').executeTakeFirstOrThrow();
    const connected = ((await workspacesView()) as { workspaces: Array<{ slug: string; agents: Array<{ account: string | null; default: boolean }> }> })
      .workspaces;
    await removeWorkspaceClaude('ana-dev', 'contoso');
    const after = await db.selectFrom('connections').select('credential_sealed').where('id', '=', row.id).executeTakeFirstOrThrow();
    const removed = ((await workspacesView()) as { workspaces: Array<{ slug: string; agents: unknown[] }> }).workspaces;
    const bad = await connectWorkspaceClaude('ana-dev', 'contoso', { token: 'no-es-un-token' }).catch((error: Error) => error.message);

    expect(row.config).toEqual({ account: 'contoso', claudeConfigDir: '/claude/contoso' });
    expect(openCredential(row.credential_sealed, KEY)).toBe(TOKEN);
    expect(connected.find((w) => w.slug === 'contoso')!.agents).toEqual([expect.objectContaining({ account: 'contoso', default: true })]);
    expect(refused).toBe('Contoso ya tiene su cuenta de Claude (contoso) con su token: quítala antes de conectar otra');
    expect(after.credential_sealed).toBeNull();
    expect(removed.find((w) => w.slug === 'contoso')!.agents).toEqual([]);
    expect(bad).toContain('Ese no es un token de Claude');
    expect(JSON.stringify(at.log)).not.toContain('sk-ant');
  });

  // #1393: as with a team, and the person's own token is theirs.
  it("takes a token in personal mode, the person's own or an account of ronin's", async () => {
    mutable.mode = 'personal';
    const profile = async () =>
      (await db.selectFrom('connections').select('actor_profile').where('integration', '=', 'github').executeTakeFirstOrThrow()).actor_profile;

    try {
      Object.assign(config, { ownerLogin: 'ronin-bot' });
      await setCodeToken('ana-dev', { token: 'ghp_nuevo' });
      const own = await profile();
      Object.assign(config, { ownerLogin: 'ana-dev' });
      await setCodeToken('ana-dev', { token: 'ghp_nuevo' });
      const other = await profile();

      expect([own, other]).toEqual(['personal', 'service_account']);
      expect(await codeCredential(db, KEY)).toBe('ghp_nuevo');
    } finally {
      Object.assign(config, { ownerLogin: '' });
    }
  });
});
