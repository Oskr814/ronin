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

const { rereadTrackerStates, setTrackerStates, trackerStates } = await import('../tracker-states.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };

// ronin's states mapped to a workspace's JIRA statuses (#1022), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('JIRA states in Ajustes → Workspaces', () => {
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

  it("reads the project's statuses with ronin's suggestion, and keeps a mapping in the connection", async () => {
    const sim = at.sim as JiraSimulator;
    const id = (name: string) => sim.statusNamed(name).id;
    const before = await trackerStates(db, 'jira', connection, 'APP');
    const states = { ...before!.suggested, in_review: [], in_progress: [id('En revisión'), id('En curso')] };

    await setTrackerStates('ana-dev', 'jira', { connection, states }, 'default');

    const after = await trackerStates(db, 'jira', connection, 'APP');
    const row = await db.selectFrom('connections').select('config').where('id', '=', connection).executeTakeFirstOrThrow();
    expect(before?.map).toBeNull();
    expect(before?.statuses.map((s) => s.name)).toEqual(['Tareas por hacer', 'En curso', 'En revisión', 'Finalizada']);
    expect(before?.suggested.in_review).toEqual([id('En revisión')]);
    expect(after?.map).toEqual(states);
    expect(row.config).toEqual({ site: SITE, issues: { blockedLabel: 'bloqueado', states } });
    expect(at.log).toEqual([
      {
        what: 'Integraciones · JIRA · estados',
        from: 'los que elige ronin',
        to: 'En curso: En revisión, En curso · En revisión: ninguno',
      },
    ]);
  });

  it("goes back to ronin's with null, and refuses a status JIRA doesn't have or another connection's", async () => {
    const suggested = (await trackerStates(db, 'jira', connection, 'APP'))!.suggested;
    await setTrackerStates('ana-dev', 'jira', { connection, states: { ...suggested, in_review: [] } }, 'default');

    const unknown = await setTrackerStates('ana-dev', 'jira', { connection, states: { done: ['nope'] } }, 'default').catch((e: Error) => e.message);
    const other = await setTrackerStates('ana-dev', 'jira', { connection: '999', states: null }, 'default').catch((e: Error) => e.message);
    await setTrackerStates('ana-dev', 'jira', { connection, states: null }, 'default');

    const row = await db.selectFrom('connections').select('config').where('id', '=', connection).executeTakeFirstOrThrow();
    expect(unknown).toBe('ese estado ya no está en JIRA: vuelve a leer los estados');
    expect(other).toBe('falta elegir el proyecto de JIRA de este workspace');
    expect(row.config).toEqual({ site: SITE, issues: { blockedLabel: 'bloqueado' } });
    expect(at.log.at(-1)).toEqual({ what: 'Integraciones · JIRA · estados', from: 'En revisión: ninguno', to: 'los que elige ronin' });
  });

  it('reads the statuses again when asked', async () => {
    const sim = at.sim as JiraSimulator;
    await trackerStates(db, 'jira', connection, 'APP');
    sim.addStatus('QA', 'indeterminate');

    const kept = await trackerStates(db, 'jira', connection, 'APP');
    await rereadTrackerStates('jira', { connection }, 'default');
    const read = await trackerStates(db, 'jira', connection, 'APP');

    expect(kept?.statuses.some((s) => s.name === 'QA')).toBe(false);
    expect(read?.statuses.some((s) => s.name === 'QA')).toBe(true);
  });
});
