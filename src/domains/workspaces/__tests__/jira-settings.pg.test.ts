import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { setConnectionCredential } from '@platform/integrations/registry/credentials.js';
import { sealedJira } from '@platform/integrations/jira/credential.js';
import { JiraSimulator } from '@platform/integrations/jira/simulator.js';

const SITE = 'https://northwind.atlassian.net';

const at = vi.hoisted(() => ({
  db: null as unknown,
  sim: null as unknown,
  log: [] as Array<{ what: string; from: string; to: string }>,
}));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
// JIRA is the simulated one, whatever the credential.
vi.mock('@platform/integrations/jira/client.js', async (original) => ({
  ...(await original<object>()),
  fetchTransport: () => (at.sim as JiraSimulator).transport,
}));

const { jiraTypes, setJiraType } = await import('../jira-settings.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };

// The issue type ronin creates a workspace's JIRA issues as (#1022), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('JIRA issue types in Ajustes → Workspaces', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let connection: string;
  const saved = mutable.connectionsKey;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'works', 'requests', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    at.log.length = 0;
    const sim = new JiraSimulator();
    sim.addProject('APP');
    at.sim = sim;
    mutable.connectionsKey = KEY;

    ({ id: connection } = await db
      .insertInto('connections')
      .values({
        integration: 'jira',
        name: 'JIRA · northwind',
        roles: ['issues'],
        actor_profile: 'personal',
        credential_kind: 'api_key',
        config: JSON.stringify({ site: SITE, issues: { blockedLabel: 'bloqueado' } }),
      })
      .returning('id')
      .executeTakeFirstOrThrow());
    await setConnectionCredential(db, connection, sealedJira({ site: SITE, email: 'persona@gmail.com', token: 'tok' }), KEY, 'ana-dev');
    const jira = { connectionId: connection, projectKey: 'APP', projectName: 'Aplicación' };
    await db
      .insertInto('workspaces')
      .values({ slug: 'default', name: 'ronin', issues_scope: JSON.stringify({ jira }) })
      .execute();
  });

  afterEach(() => {
    mutable.connectionsKey = saved;
  });

  it("lists the project's types, a task by default, and keeps the one chosen in the connection", async () => {
    const before = await jiraTypes(db, connection, 'APP');

    await setJiraType('ana-dev', { connection, type: '2' }, 'default');

    const after = await jiraTypes(db, connection, 'APP');
    const row = await db.selectFrom('connections').select('config').where('id', '=', connection).executeTakeFirstOrThrow();
    expect(before?.find((t) => t.default)?.name).toBe('Tarea');
    expect(after?.find((t) => t.default)?.name).toBe('Historia');
    expect(row.config).toEqual({ site: SITE, issues: { blockedLabel: 'bloqueado', defaultType: '2' } });
    expect(at.log).toEqual([{ what: 'Integraciones · JIRA · tipo de incidencia', from: 'Tarea', to: 'Historia' }]);
  });

  it("refuses a type the project doesn't have, or another connection's", async () => {
    const epic = setJiraType('ana-dev', { connection, type: '1' }, 'default');
    const other = setJiraType('ana-dev', { connection: '999', type: '2' }, 'default');

    await expect(epic).rejects.toThrow('ese tipo no está entre los del proyecto');
    await expect(other).rejects.toThrow('falta elegir el proyecto');
    expect(at.log).toEqual([]);
  });
});
