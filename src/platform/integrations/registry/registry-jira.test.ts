import { describe, expect, it } from 'vitest';
import { seal } from '@platform/crypto/sealed.js';
import { sealedJira } from '@platform/integrations/jira/credential.js';
import { JiraSimulator } from '@platform/integrations/jira/simulator.js';
import { CONNECTION_CREDENTIAL_PURPOSE, createConnectionRegistry } from './registry.js';
import type { ConnectionRow, ConnectionStore } from './store.js';

// A JIRA connection in the registry (#501): its credential sealed as JSON,
// the project of the workspaces that use it, and what it says when
// something is missing.

const SECRET = 'una-clave-de-prueba-de-32-caracteres-o-mas';
const CREDENTIAL = { site: 'https://northwind.atlassian.net', email: 'persona@gmail.com', token: 'ATATT-juguete' };

function jiraRow(patch: Partial<ConnectionRow> = {}): ConnectionRow {
  return {
    id: '9',
    integration: 'jira',
    name: 'JIRA · northwind',
    roles: ['issues'],
    actor_profile: 'personal',
    credential_kind: 'api_key',
    credential_sealed: seal(sealedJira(CREDENTIAL), SECRET, CONNECTION_CREDENTIAL_PURPOSE),
    config: { site: CREDENTIAL.site },
    disabled_at: null,
    ...patch,
  };
}

function registryOf(row: ConnectionRow, projects: string[], sim = new JiraSimulator()) {
  const seen: Array<{ site: string; email: string; token: string }> = [];
  const store: ConnectionStore = {
    connection: async (id) => (id === row.id ? row : null),
    repos: async () => [],
    person: async () => null,
    linearTeams: async () => [],
    jiraProjects: async () => projects,
  };
  const registry = createConnectionRegistry({
    store,
    personTokens: { tokenOf: async () => null },
    credentialSecret: SECRET,
    jiraTransport: (credential) => (seen.push(credential), sim.transport),
  });

  return { registry, seen, sim };
}

describe('a JIRA connection (#501)', () => {
  it("builds JIRA's issues for the project of its workspaces, with the connection's credential, writing as the token's person", async () => {
    const sim = new JiraSimulator();
    sim.addProject('APP');
    const { id } = sim.createIssue('APP', { summary: 'El total' });
    const { registry, seen } = registryOf(jiraRow(), ['APP'], sim);

    const issues = await registry.resolve('9', 'issues');
    const work = await issues.get({ connectionId: '9', kind: 'work', id });

    expect(seen).toEqual([CREDENTIAL]);
    expect(issues.actor).toMatchObject({ profile: 'personal', identity: { id: sim.viewer } });
    expect(work).toMatchObject({ key: 'APP-1', title: 'El total', status: 'open' });
  });

  it('says what is missing: a project, one project only, the credential, and no other role', async () => {
    const none = registryOf(jiraRow(), []);
    const two = registryOf(jiraRow(), ['APP', 'OPS']);
    const without = registryOf(jiraRow({ credential_sealed: null }), ['APP']);
    const wrong = registryOf(jiraRow({ credential_sealed: seal('no es json', SECRET, CONNECTION_CREDENTIAL_PURPOSE) }), ['APP']);

    await expect(none.registry.resolve('9', 'issues')).rejects.toThrow(/ningún workspace eligió un proyecto/);
    await expect(two.registry.resolve('9', 'issues')).rejects.toThrow(/proyectos distintos/);
    await expect(without.registry.resolve('9', 'issues')).rejects.toThrow(/falta el token de JIRA/);
    await expect(wrong.registry.resolve('9', 'issues')).rejects.toThrow(/hay que guardarla de nuevo/);
    await expect(two.registry.resolve('9', 'code')).rejects.toThrow(/no tiene el rol code/);
  });
});
