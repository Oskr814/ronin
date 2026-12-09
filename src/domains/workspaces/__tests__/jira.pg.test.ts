import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { openCredential, readinessBySlug } from '@platform/integrations/registry/credentials.js';
import { openedJira } from '@platform/integrations/jira/credential.js';

const WORKSPACE_SLUG = 'default';
const SITE = 'https://northwind.atlassian.net';

const at = vi.hoisted(() => ({
  db: null as unknown,
  log: [] as Array<{ what: string; from: string; to: string }>,
  // What JIRA answers for each token: its person and the projects it sees.
  tokens: {} as Record<string, { account: { id: string; name: string }; projects: Array<{ key: string; name: string }> }>,
}));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
vi.mock('@platform/integrations/jira/credential.js', async (original) => ({
  ...(await original<object>()),
  checkJira: async ({ token }: { token: string }) =>
    at.tokens[token] ? { ok: true, ...at.tokens[token] } : { ok: false, error: 'JIRA no reconoce el correo y el token' },
}));

const { jiraView, removeJira, setJiraCredential, setJiraProject } = await import('../jira.js');
const { useJiraIssues } = await import('../connections.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };
const APP = { key: 'APP', name: 'Aplicación' };
const OPS = { key: 'OPS', name: 'Operaciones' };
const ANA = { id: 'acc-ana', name: 'Ana' };

// JIRA in a workspace (#501), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('JIRA in Ajustes → Workspaces', () => {
  let db: Db;
  let drop: () => Promise<void>;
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
    at.tokens = {
      'tok-dos': { account: ANA, projects: [APP, OPS] },
      'tok-uno': { account: ANA, projects: [APP] },
    };
    mutable.connectionsKey = KEY;
    await db.insertInto('workspaces').values({ slug: WORKSPACE_SLUG, name: 'ronin', issues_scope: '{}' }).execute();
  });

  afterEach(() => {
    mutable.connectionsKey = saved;
  });

  it('keeps the site, the e-mail and the token sealed only if JIRA takes them, and takes a lone project', async () => {
    await expect(setJiraCredential('ana-dev', { site: 'northwind.example.com', email: 'persona@gmail.com', token: 'tok-uno' })).rejects.toThrow(
      'el sitio es https://<nombre>.atlassian.net',
    );
    await expect(setJiraCredential('ana-dev', { site: SITE, email: 'persona@gmail.com', token: 'tok-malo' })).rejects.toThrow('JIRA no reconoce');

    await setJiraCredential('ana-dev', { site: `${SITE}/`, email: ' persona@gmail.com ', token: ' tok-uno ' });

    const [row] = await db.selectFrom('connections').selectAll().execute();
    expect(row).toMatchObject({ integration: 'jira', name: 'JIRA · northwind', roles: ['issues'], actor_profile: 'personal', config: { site: SITE } });
    expect(openedJira(openCredential(row!.credential_sealed, KEY))).toEqual({ site: SITE, email: 'persona@gmail.com', token: 'tok-uno' });
    expect((await jiraView(db)).scope).toEqual({ connectionId: row!.id, projectKey: 'APP', projectName: 'Aplicación' });
    expect(at.log).toEqual([
      { what: 'Integraciones · JIRA · conexión', from: 'sin conectar', to: `${SITE} (Ana)` },
      { what: 'Integraciones · JIRA · proyecto', from: 'sin elegir', to: 'Aplicación (APP)' },
    ]);
    expect(JSON.stringify(at.log)).not.toContain('tok-');
  });

  it('chooses the project among the ones the token sees, then JIRA for the issues, and the workspace has its issues ready', async () => {
    await setJiraCredential('ana-dev', { site: SITE, email: 'persona@gmail.com', token: 'tok-dos' });
    const { id } = await db.selectFrom('connections').select('id').executeTakeFirstOrThrow();
    const before = await jiraView(db);

    await expect(useJiraIssues(db, 'ana-dev')).rejects.toThrow('todavía no eligió un proyecto');
    await expect(setJiraProject('ana-dev', { connection: id, project: 'NADA' })).rejects.toThrow('ese proyecto no está');
    await setJiraProject('ana-dev', { connection: id, project: 'OPS' });
    await useJiraIssues(db, 'ana-dev');

    const workspace = await db.selectFrom('workspaces').select('issues_connection_id').executeTakeFirstOrThrow();
    const ready = await readinessBySlug(db, KEY);
    expect(before.scope).toBeNull();
    expect(before.connections).toEqual([expect.objectContaining({ id, site: SITE, credential: true })]);
    expect(workspace.issues_connection_id).toBe(id);
    expect(ready.missing).not.toContain('issues');
    expect(
      await db
        .selectFrom('events')
        .select(['kind', 'payload'])
        .where('kind', 'in', ['workspace.jira_project', 'workspace.issues_chosen'])
        .orderBy('id')
        .execute(),
    ).toEqual([
      { kind: 'workspace.jira_project', payload: { by: 'ana-dev', project: 'OPS' } },
      { kind: 'workspace.issues_chosen', payload: { by: 'ana-dev', integration: 'jira', project: 'OPS' } },
    ]);
  });

  it('refuses another while the workspace has its connection, takes it out, and the issues are not ready', async () => {
    await setJiraCredential('ana-dev', { site: SITE, email: 'persona@gmail.com', token: 'tok-uno' });
    await useJiraIssues(db, 'ana-dev');

    const refused = await setJiraCredential('ana-dev', { site: SITE, email: 'persona@gmail.com', token: 'tok-dos' }).catch((error: Error) => error.message);
    await removeJira('ana-dev');

    const workspace = await db.selectFrom('workspaces').select(['issues_connection_id', 'issues_scope']).executeTakeFirstOrThrow();
    const connection = await db.selectFrom('connections').select(['disabled_at', 'credential_sealed']).executeTakeFirstOrThrow();
    expect(refused).toBe('este workspace ya tiene JIRA conectado (JIRA · northwind): quítalo antes de conectar otro');
    expect(workspace).toEqual({ issues_connection_id: null, issues_scope: {} });
    expect(connection).toMatchObject({ credential_sealed: null, disabled_at: expect.any(Date) });
    expect((await readinessBySlug(db, KEY)).missing).toContain('issues');
  });

  it('joins the connection another workspace has for the same site and person, without touching its token', async () => {
    await setJiraCredential('ana-dev', { site: SITE, email: 'persona@gmail.com', token: 'tok-uno' });
    await db.insertInto('workspaces').values({ slug: 'ops', name: 'Operaciones', issues_scope: '{}' }).execute();

    await setJiraCredential('ana-dev', { site: SITE, email: 'persona@gmail.com', token: 'tok-dos' }, 'ops');
    await removeJira('ana-dev', 'ops');

    const rows = await db.selectFrom('connections').select(['credential_sealed', 'disabled_at']).execute();
    expect(rows).toHaveLength(1);
    expect(openedJira(openCredential(rows[0]!.credential_sealed, KEY))?.token).toBe('tok-uno');
    expect(rows[0]!.disabled_at).toBeNull();
  });
});
