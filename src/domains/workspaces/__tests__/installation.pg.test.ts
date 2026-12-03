import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountName } from '@platform/claude/claude-usage.js';
import { config } from '@platform/config/config.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { prepareInstallation } from '@domains/model/installation.js';
import { createWorkspace, listWorkspaces } from '@domains/workspaces/workspaces.js';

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

  it("gives the first workspace the installation's GitHub and agents, and the next one a GitHub of its own", async () => {
    await prepareInstallation(db);

    await createWorkspace(db, { name: 'Tienda', slug: 'tienda' }, 'carla', { defaultAgent: ACCOUNT });
    await createWorkspace(db, { name: 'Contoso', slug: 'contoso' }, 'carla');

    const [contoso, tienda] = await listWorkspaces(db);
    expect(tienda).toMatchObject({ slug: 'tienda', code: 'GitHub', agents: [{ name: `Claude · ${ACCOUNT}`, default: true }] });
    expect(contoso).toMatchObject({ slug: 'contoso', code: 'GitHub · Contoso', agents: [] });
  });
});
