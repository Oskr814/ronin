import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountName } from '@platform/claude/claude-usage.js';
import { config } from '@platform/config/config.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { prepareInstallation } from '@domains/model/installation.js';
import { setConnectionCredential } from '@platform/integrations/registry/credentials.js';
import { createWorkspace, listWorkspaces, setWorkspaceAgent } from '@domains/workspaces/workspaces.js';

// An installation before its first workspace (#662): the API makes its
// GitHub and Claude connections when it starts, and the first workspace,
// created by hand, takes them. Invented names. The Claude account is the
// global one (CLAUDE_CONFIG_DIR), whatever the shell running the tests says.
const ACCOUNT = accountName(config.claudeConfigDir ?? '');

describe.skipIf(!TEST_DATABASE_URL)('a new installation', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    for (const table of ['events', 'projects', 'workspace_agents', 'workspace_members', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
  });

  it('has its GitHub and its Claude account before any repo or workspace, and makes them once', async () => {
    await prepareInstallation(db);
    await prepareInstallation(db);

    const connections = await db.selectFrom('connections').select(['integration', 'name']).orderBy('id').execute();

    expect(connections).toEqual([
      { integration: 'github', name: 'GitHub' },
      { integration: 'claude', name: `Claude · ${ACCOUNT}` },
    ]);
    expect(await db.selectFrom('workspaces').select('id').execute()).toEqual([]);
  });

  it("gives the first workspace the installation's GitHub and connected agents, and the next one a GitHub of its own", async () => {
    await prepareInstallation(db);
    const claude = await db.selectFrom('connections').select('id').where('integration', '=', 'claude').executeTakeFirstOrThrow();
    await setConnectionCredential(db, claude.id, 'sk-ant-oat-prueba', 'clave', 'carla');

    await createWorkspace(db, { name: 'Tienda', slug: 'tienda' }, 'carla', { defaultAgent: ACCOUNT });
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');

    const [contoso, tienda] = await listWorkspaces(db);
    expect(tienda).toMatchObject({ slug: 'tienda', code: 'GitHub', agents: [{ name: `Claude · ${ACCOUNT}`, default: true }] });
    expect(contoso).toMatchObject({ slug: 'contoso', code: 'GitHub · Contoso', agents: [] });
  });

  const codexGateway = async () =>
    (
      await db
        .insertInto('connections')
        .values({
          integration: 'codex',
          name: 'Codex · gateway',
          roles: ['agent'],
          actor_profile: 'service_account',
          credential_kind: 'gateway',
          config: JSON.stringify({ account: 'gateway-1', baseUrl: 'https://gateway.example.com' }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

  it('leaves a Claude account without its token out of the first workspace: the default is the first agent connected', async () => {
    // Arrange
    await prepareInstallation(db);
    await createWorkspace(db, { name: 'Tienda', slug: 'tienda' }, 'carla', { defaultAgent: ACCOUNT });
    const [empty] = await listWorkspaces(db);

    // Act
    await setWorkspaceAgent(db, 'tienda', await codexGateway(), true, 'carla');

    // Assert
    const [tienda] = await listWorkspaces(db);
    expect(empty!.agents).toEqual([]);
    expect(tienda!.agents).toMatchObject([{ name: 'Codex · gateway', default: true }]);
  });

  it('takes the default from a Claude account never connected, not from one with its token', async () => {
    // Arrange
    await prepareInstallation(db);
    await createWorkspace(db, { name: 'Tienda', slug: 'tienda' }, 'carla');
    const claude = await db.selectFrom('connections').select('id').where('integration', '=', 'claude').executeTakeFirstOrThrow();
    const codex = await codexGateway();
    const defaultAfterCodex = async () => {
      await setWorkspaceAgent(db, 'tienda', codex, false, 'carla');
      await setWorkspaceAgent(db, 'tienda', claude.id, true, 'carla');
      await setWorkspaceAgent(db, 'tienda', codex, true, 'carla');

      return (await listWorkspaces(db))[0]!.agents.find((a) => a.default)?.integration;
    };

    // Act
    const without = await defaultAfterCodex();
    await setWorkspaceAgent(db, 'tienda', claude.id, false, 'carla');
    await setConnectionCredential(db, claude.id, 'sk-ant-oat-prueba', 'clave', 'carla');
    const connected = await defaultAfterCodex();

    // Assert
    expect([without, connected]).toEqual(['codex', 'claude']);
  });
});
