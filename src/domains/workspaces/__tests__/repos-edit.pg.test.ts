import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

const config = vi.hoisted(() => ({ worktreeBaseRef: 'origin/main', agentModel: 'opus', agentEffort: 'high' }));
vi.mock('@platform/config/config.js', () => ({
  config,
  taskEnvModel: () => undefined,
  taskEnvEffort: () => undefined,
  taskDefaultModel: (t: string) => (t === 'write-update' ? 'haiku' : undefined),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/linear/linear-api.js', () => ({ linearKey: () => null, teamPlanning: async () => null }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoApps: async () => ['backoffice', 'tienda'],
}));

const { readSettingsLog } = await import('../settings.js');
const { editRepo, reposView } = await import('../repos.js');
const { loadRepos } = await import('@platform/config/repos.js');

const SC = 'northwind/shoppingcart';
let db: Db;
let drop: () => Promise<void>;
// Each repo's entry as the base has it (#662).
const file = async () => (await db.selectFrom('projects').select('config').orderBy('id').execute()).map((r) => r.config as Record<string, any>);
const edit = async (body: Record<string, unknown>) => editRepo('jefa', SC, body, await loadRepos());

beforeAll(async () => {
  if (!TEST_DATABASE_URL) return;
  ({ db, drop } = await testDb());
});
afterAll(async () => {
  setDb(null);
  await drop?.();
});

beforeEach(async () => {
  if (!TEST_DATABASE_URL) return;
  setDb(db);
  await db.deleteFrom('projects').execute();
  const workspace =
    (await db.selectFrom('workspaces').select('id').where('slug', '=', 'tienda').executeTakeFirst()) ??
    (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow());
  for (const entry of [
    {
      productRepo: SC,
      productRepoPath: '/sc',
      claudeConfigDir: '/c',
      extra: 'se queda',
      portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' } }, notifyTo: ['ana@x.com', 'luis@x.com'] },
    },
    { productRepo: 'Contoso/contoso', productRepoPath: '/bm' },
  ])
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace.id, repo: entry.productRepo, config: JSON.stringify(entry) })
      .execute();
  process.env.LINEAR_API_KEY_NORTHWIND = 'lin_x';
  process.env.ANTHROPIC_API_KEY_NORTHWIND = 'sk-ant-x';
});

describe.runIf(TEST_DATABASE_URL)('editRepo', () => {
  it("writes the change into the repo's entry, keeps what it doesn't touch, and the Registro", async () => {
    await edit({ baseRef: 'origin/develop' });
    await edit({ portalName: 'Northwind HN' });
    const sc = (await file())[0];
    expect(sc).toMatchObject({ worktreeBaseRef: 'origin/develop', extra: 'se queda', claudeConfigDir: '/c', portal: { name: 'Northwind HN' } });
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual([
      `Repositorios · ${SC} · nombre en el portal: Northwind → Northwind HN`,
      `Repositorios · ${SC} · rama base: la de .env (origin/main) → origin/develop`,
    ]);
  });

  it('puts an app of ronin.app.json in the portal and takes it out, but never the last one', async () => {
    await edit({ app: { id: 'tienda', portal: true } });
    await edit({ app: { id: 'tienda', name: 'Tienda', description: 'La tienda en línea' } });
    expect((await file())[0].portal.apps.tienda).toEqual({ name: 'Tienda', description: 'La tienda en línea' });
    await edit({ app: { id: 'backoffice', portal: false } });
    await expect(edit({ app: { id: 'tienda', portal: false } })).rejects.toThrow(/al menos una/);
    await expect(edit({ app: { id: 'otra', portal: true } })).rejects.toThrow(/ronin.app.json/);
    expect(Object.keys((await file())[0].portal.apps)).toEqual(['tienda']);
  });

  it('turns nightly exploration, deploys, Linear and the agents on and off', async () => {
    await edit({ app: { id: 'backoffice', explore: true } });
    await edit({ deploy: { on: true, selective: true } });
    await edit({ linear: 'LINEAR_API_KEY_NORTHWIND' });
    await edit({ app: { id: 'backoffice', project: 'Mejoras de backoffice' } });
    await edit({ agent: { model: 'sonnet' } });
    expect((await file())[0]).toMatchObject({
      explore: ['backoffice'],
      deploy: { selective: true },
      linear: { apiKeyEnv: 'LINEAR_API_KEY_NORTHWIND', explorationProject: { backoffice: 'Mejoras de backoffice' } },
      agent: { model: 'sonnet' },
    });
    await edit({ app: { id: 'backoffice', explore: false } });
    await edit({ deploy: { on: false } });
    await edit({ linear: null });
    await edit({ agent: { model: null } });
    const sc = (await file())[0];
    expect(sc.explore).toBeUndefined();
    expect(sc.deploy).toBeUndefined();
    expect(sc.linear).toBeUndefined();
    expect(sc.agent).toBeUndefined();
  });

  it('turns the bitácora off in the portal and on in the previews, app by app (#437)', async () => {
    await edit({ app: { id: 'backoffice', knowledgePortal: false, knowledgePreviews: true } });
    expect((await file())[0].knowledge).toEqual({ portalOff: ['backoffice'], previews: ['backoffice'] });
    await edit({ app: { id: 'backoffice', knowledgePortal: true } });
    expect((await file())[0].knowledge).toEqual({ previews: ['backoffice'] });
    await edit({ app: { id: 'backoffice', knowledgePreviews: false } });
    expect((await file())[0].knowledge).toBeUndefined();
    await expect(edit({ app: { id: 'backoffice', knowledgePreviews: 'sí' } })).rejects.toThrow(/sí o no/);
  });

  it('turns the bitácora on in the runs that change code, for the whole repo (#442)', async () => {
    await edit({ app: { id: 'backoffice', knowledgePreviews: true } });
    await edit({ knowledgeCode: true });
    expect((await file())[0].knowledge).toEqual({ previews: ['backoffice'], code: true });
    await edit({ app: { id: 'backoffice', knowledgePreviews: false } });
    expect((await file())[0].knowledge).toEqual({ code: true });
    await edit({ knowledgeCode: false });
    expect((await file())[0].knowledge).toBeUndefined();
    await expect(edit({ knowledgeCode: 'sí' })).rejects.toThrow(/sí o no/);
  });

  it('turns the nightly exploration off without taking the app out of the exploration (#426)', async () => {
    await expect(edit({ app: { id: 'backoffice', nightly: false } })).rejects.toThrow(/primero prende/);
    await edit({ app: { id: 'backoffice', explore: true } });
    await edit({ app: { id: 'backoffice', nightly: false } });
    expect((await file())[0]).toMatchObject({ explore: ['backoffice'], exploreNightlyOff: ['backoffice'] });
    await edit({ app: { id: 'backoffice', nightly: true } });
    expect((await file())[0].exploreNightlyOff).toBeUndefined();
    await edit({ app: { id: 'backoffice', nightly: false } });
    await edit({ app: { id: 'backoffice', explore: false } });
    expect((await file())[0].explore).toBeUndefined();
    expect((await file())[0].exploreNightlyOff).toBeUndefined();
  });

  it("sets the automatic deploy's tag pattern (#353), only with picked PRs and a pattern that works", async () => {
    await edit({ deploy: { on: true } });
    await expect(edit({ deploy: { auto: 'v{major}.{minor}.{patch+1}' } })).rejects.toThrow(/Solo lo que elijas/);
    await expect(edit({ deploy: { selective: true, auto: 'v{major}.{minor}.{patch}' } })).rejects.toThrow(/subir algún número/);
    await edit({ deploy: { selective: true, auto: ' v{major}.{minor}.{patch+1} ' } });
    expect((await file())[0].deploy).toEqual({ selective: true, auto: { tag: 'v{major}.{minor}.{patch+1}' } });
    await edit({ deploy: { auto: null } });
    expect((await file())[0].deploy).toEqual({ selective: true });
  });

  it('sets how many tasks of the repo run at once, and back to the general one', async () => {
    await edit({ concurrency: 2 });
    expect((await file())[0].concurrency).toBe(2);
    await edit({ concurrency: null });
    expect((await file())[0].concurrency).toBeUndefined();
    await expect(edit({ concurrency: 0 })).rejects.toThrow(/entre 1 y 10/);
    await expect(edit({ concurrency: 2.5 })).rejects.toThrow(/entre 1 y 10/);
  });

  it("turns the auto-merge of ronin's PRs off and on, writing only the false", async () => {
    await edit({ autoMerge: false });
    expect((await file())[0].autoMerge).toBe(false);
    await edit({ autoMerge: true });
    expect((await file())[0].autoMerge).toBeUndefined();
    await expect(edit({ autoMerge: 'no' })).rejects.toThrow(/sí o no/);
  });

  it("refuses what isn't valid, and writes nothing then", async () => {
    const before = await file();
    await expect(edit({ linear: 'LINEAR_API_KEY_NO_EXISTE' })).rejects.toThrow(/no está en .env/);
    await expect(edit({ agent: { model: 'gpt' } })).rejects.toThrow(/modelo/);
    await expect(edit({ baseRef: 'rama con espacios' })).rejects.toThrow(/rama base/);
    await expect(edit({ notifyTo: ['ana@x.com', 'otro@x.com'] })).rejects.toThrow(/solo se quitan/);
    await expect(editRepo('jefa', 'otro/repo', { baseRef: 'x' }, await loadRepos())).rejects.toThrow(/no está en ronin/);
    expect(await file()).toEqual(before);
  });

  it('keeps a manifest in ronin for the repo, checked like its own, and takes it out (#925)', async () => {
    const text = JSON.stringify({
      apps: {
        tienda: {
          path: 'web',
          steps: [{ start: 'npm run dev', name: 'web' }],
          baseUrl: 'http://127.0.0.1:3000',
          users: [{ role: 'admin', username: 'admin@example.com', password: 'seed' }],
          login: [{ goto: '/login' }],
        },
      },
    });

    await edit({ appManifest: text });
    const saved = (await file())[0].appManifest;
    await expect(edit({ appManifest: '{"apps": {}}' })).rejects.toThrow(/al menos una aplicación/);
    await expect(edit({ appManifest: '{"apps": {"tienda": {"steps": [{"start": "x", "name": "x"}]}}}' })).rejects.toThrow(
      /tienda.users debe ser una lista no vacía/,
    );
    const unchanged = await edit({ appManifest: text });
    await edit({ appManifest: null });

    expect(saved).toMatchObject({ text, by: 'jefa' });
    expect(Number.isNaN(Date.parse(saved.at))).toBe(false);
    expect(unchanged).toEqual({ changed: 0 });
    expect((await file())[0].appManifest).toBeUndefined();
    expect((await readSettingsLog()).map((e) => [e.what, e.from, e.to])).toEqual(
      expect.arrayContaining([
        [`Repositorios · ${SC} · manifiesto guardado en ronin`, 'ninguno', 'con tienda'],
        [`Repositorios · ${SC} · manifiesto guardado en ronin`, 'con tienda', 'ninguno'],
      ]),
    );
  });

  it('keeps each version with who, why and when, and goes back to an earlier one (#925)', async () => {
    const text = (path: string) =>
      JSON.stringify({
        apps: {
          tienda: {
            path,
            steps: [{ start: 'npm run dev', name: 'web' }],
            baseUrl: 'http://127.0.0.1:3000',
            users: [{ role: 'admin', username: 'admin@example.com', password: 'seed' }],
            login: [{ goto: '/login' }],
          },
        },
      });
    await edit({ appManifest: text('web') });
    await edit({ appManifest: text('apps/web'), why: 'La app se movió a apps/web' });
    const first = (await file())[0].appManifest.history[0];

    await edit({ appManifestRevert: first.at });
    const kept = (await file())[0].appManifest;

    expect(first).toMatchObject({ text: text('web'), by: 'jefa', why: 'Editado a mano en Ajustes' });
    expect(kept).toMatchObject({ text: text('web'), by: 'jefa', why: expect.stringContaining('Volver a la versión del') });
    expect(kept.history.map((h: { text: string; why: string }) => [h.text, h.why])).toEqual([
      [text('apps/web'), 'La app se movió a apps/web'],
      [text('web'), 'Editado a mano en Ajustes'],
    ]);
    await expect(edit({ appManifestRevert: '2020-01-01T00:00:00.000Z' })).rejects.toThrow(/ya no está en el historial/);
  });

  it('only takes addresses off portal.notifyTo', async () => {
    await edit({ notifyTo: ['luis@x.com'] });
    expect((await file())[0].portal.notifyTo).toEqual(['luis@x.com']);
    await edit({ notifyTo: [] });
    expect((await file())[0].portal.notifyTo).toBeUndefined();
  });
});

describe.runIf(TEST_DATABASE_URL)('reposView', () => {
  it('lists each repo with its apps, and the Linear keys of .env by name only', async () => {
    const view = (await reposView(await loadRepos())) as {
      linearKeys: string[];
      repos: Array<{ repo: string; apps: Array<{ id: string; portal: boolean; inManifest: boolean }> }>;
    };
    expect(view.linearKeys).toContain('LINEAR_API_KEY_NORTHWIND');
    expect(JSON.stringify(view)).not.toContain('lin_x');
    // The API fallback is gone (#508): nothing of an Anthropic key is listed.
    expect(JSON.stringify(view)).not.toContain('ANTHROPIC_API_KEY');
    expect(JSON.stringify(view)).not.toContain('sk-ant-x');
    expect(view.repos[0].apps.map((a) => [a.id, a.portal])).toEqual([
      ['backoffice', true],
      ['tienda', false],
    ]);
  });

  it("says where the repo's apps come from: its own file and the one ronin keeps (#925)", async () => {
    const text = JSON.stringify({
      apps: {
        tienda: {
          path: 'web',
          steps: [{ start: 'npm run dev', name: 'web' }],
          baseUrl: 'http://127.0.0.1:3000',
          users: [{ role: 'admin', username: 'admin@example.com', password: 'seed' }],
          login: [{ goto: '/login' }],
        },
      },
    });
    await editRepo('jefa', SC, { appManifest: text }, await loadRepos());

    const view = (await reposView(await loadRepos())) as { repos: Array<{ manifest: { own: string | null; stored: { text: string; by: string } | null } }> };

    expect(view.repos[0].manifest).toMatchObject({ own: null, stored: { text, by: 'jefa' } });
    expect(view.repos[1].manifest).toEqual({ own: null, stored: null });
  });
});
