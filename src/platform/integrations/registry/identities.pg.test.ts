import { generateKeyPairSync } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, defaultGithubToken } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { installationTokens } from '@platform/integrations/github/app.js';
import { bootCredentials } from './boot.js';
import { setConnectionCredential, setGithubApp, setGithubToken } from './credentials.js';
import { appWebhookSecrets, commitIdentity, identityOf, setIdentities } from './identities.js';

// The slug of the workspace these tests make (#662: none is special).
const WORKSPACE_SLUG = 'default';

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string; githubToken: string; githubLogin: string };
const repo = (productRepo: string) => ({ productRepo, productRepoPath: `/r/${productRepo}` });

// #688: each workspace its own GitHub, and ronin, in each repo, goes as its workspace's.
describe.skipIf(!TEST_DATABASE_URL)("each workspace's GitHub", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let contoso: string;
  let github: string;
  const saved = {
    key: mutable.connectionsKey,
    token: mutable.githubToken,
    login: mutable.githubLogin,
    env: process.env.RONIN_GITHUB_TOKEN,
    gh: process.env.GH_TOKEN,
  };
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
    github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', credential_kind: 'token', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    contoso = (
      await db
        .insertInto('connections')
        .values({
          integration: 'github',
          name: 'GitHub · Contoso',
          roles: ['issues', 'code'],
          actor_profile: 'service_account',
          credential_kind: 'token',
          config: '{}',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const base = (
      await db
        .insertInto('workspaces')
        .values({ slug: WORKSPACE_SLUG, name: 'ronin', code_connection_id: github, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const other = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'contoso', name: 'Contoso', code_connection_id: contoso, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('projects')
      .values([
        { workspace_id: base, repo: 'northwind/tienda', config: '{}' },
        { workspace_id: other, repo: 'contoso/contoso', config: '{}' },
      ])
      .execute();
    mutable.connectionsKey = KEY;
    await setConnectionCredential(db, github, 'ghp_de_ronin', KEY, 'test');
    vi.spyOn(installationTokens, 'token').mockResolvedValue('ghs_de_contoso');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setIdentities([]);
    Object.assign(mutable, { connectionsKey: saved.key, githubToken: saved.token, githubLogin: saved.login });
    process.env.RONIN_GITHUB_TOKEN = saved.env;
    process.env.GH_TOKEN = saved.gh;
  });

  it("goes in each repo with its workspace's token and login, and with the installation's outside one", async () => {
    await setGithubToken(db, contoso, 'ghp_de_contoso', KEY, 'test', 'ronin-contoso');

    await bootCredentials(db);

    const inContoso = await withActiveRepo(repo('contoso/contoso'), async () => [config.githubToken, config.githubLogin]);
    const inTienda = await withActiveRepo(repo('northwind/tienda'), async () => config.githubToken);
    expect(inContoso).toEqual(['ghp_de_contoso', 'ronin-contoso']);
    expect(inTienda).toBe('ghp_de_ronin');
    expect(config.githubToken).toBe('ghp_de_ronin');
    expect(defaultGithubToken()).toBe('ghp_de_ronin');
  });

  it("goes as a workspace's GitHub App, its bot and its installation's token, and takes its webhooks", async () => {
    await setGithubApp(
      db,
      contoso,
      { appId: '1', slug: 'ronin-contoso', installationId: '2', botId: '3' },
      { privateKey, webhookSecret: 'whs_contoso' },
      KEY,
      'test',
    );

    await bootCredentials(db);

    const inContoso = await withActiveRepo(repo('contoso/contoso'), async () => [config.githubToken, config.githubLogin]);
    expect(inContoso).toEqual(['ghs_de_contoso', 'ronin-contoso[bot]']);
    expect(identityOf('Contoso/Contoso')?.app?.email).toBe('3+ronin-contoso[bot]@users.noreply.github.com');
    expect(appWebhookSecrets()).toEqual(['whs_contoso']);
    expect(config.githubLogin).not.toBe('ronin-contoso[bot]');
  });

  // #610: the default workspace's App, as a workspace's own (#688): its repos' commits go as its bot.
  it("commits as the default App's bot in the repos without a GitHub of their own, and as the host's user with a token", async () => {
    await setGithubApp(
      db,
      github,
      { appId: '7', slug: 'ronin-tienda', installationId: '8', botId: '9' },
      { privateKey, webhookSecret: 'whs_tienda' },
      KEY,
      'test',
    );
    await setGithubToken(db, contoso, 'ghp_de_contoso', KEY, 'test', 'ronin-contoso');

    await bootCredentials(db);

    expect(commitIdentity('northwind/tienda')).toEqual({ name: 'ronin-tienda[bot]', email: '9+ronin-tienda[bot]@users.noreply.github.com' });
    expect(commitIdentity('contoso/contoso')).toBeNull();
    expect(appWebhookSecrets()).toEqual(['whs_tienda']);
  });

  it("goes with the installation's in a workspace whose GitHub has no credential yet", async () => {
    await bootCredentials(db);

    const inContoso = await withActiveRepo(repo('contoso/contoso'), async () => config.githubToken);

    expect(inContoso).toBe('ghp_de_ronin');
    expect(identityOf('contoso/contoso')).toBeNull();
  });
});
