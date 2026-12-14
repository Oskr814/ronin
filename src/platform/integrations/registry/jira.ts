import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { stateMapOf } from '@platform/integrations/contract/states.js';
import { fetchTransport, JiraClient, type JiraTransport } from '@platform/integrations/jira/client.js';
import { openedJira } from '@platform/integrations/jira/credential.js';
import { JiraIssues } from '@platform/integrations/jira/issues.js';
import type { JiraSettings } from '@platform/integrations/jira/workflow.js';
import type { ConnectionRow, ConnectionStore } from './store.js';

// JIRA's issues (#501), for the project of the workspaces that use the
// connection: one project per connection, as Linear's team. Its credential
// (the site, the e-mail and the API token) comes opened by the registry.
export async function jiraRole(
  row: ConnectionRow,
  opened: string,
  role: string,
  store: Pick<ConnectionStore, 'jiraProjects' | 'connection'>,
  transport?: (credential: { site: string; email: string; token: string }) => JiraTransport,
): Promise<JiraIssues> {
  if (role !== 'issues') throw new IntegrationError('unsupported', `${row.name}: JIRA no tiene el rol ${role}`);

  const credential = openedJira(opened);
  if (!credential) throw new IntegrationError('unauthorized', `${row.name}: la credencial no es la de JIRA; hay que guardarla de nuevo`);

  const projects = await store.jiraProjects(row.id);
  if (projects.length === 0) throw new IntegrationError('invalid', `${row.name}: ningún workspace eligió un proyecto de JIRA con esta conexión`);
  if (projects.length > 1)
    throw new IntegrationError('unsupported', `${row.name}: los workspaces que la usan eligieron proyectos distintos; una conexión sirve a un proyecto`);

  const issues = (row.config.issues ?? {}) as Record<string, unknown>;
  const blockedLabel = typeof issues.blockedLabel === 'string' ? issues.blockedLabel : undefined;

  return JiraIssues.connect({
    connectionId: row.id,
    client: new JiraClient((transport ?? fetchTransport)(credential)),
    site: credential.site,
    project: projects[0]!,
    // An API token is a person's: it writes as them.
    profile: row.actor_profile ?? 'personal',
    ...(blockedLabel ? { blockedLabel } : {}),
    // Read again as Ajustes changes them (#1022): the connection outlives its settings.
    settings: async () => settingsOf((await store.connection(row.id))?.config.issues),
  });
}

export function settingsOf(issues: unknown): JiraSettings {
  const conf = (issues ?? {}) as Record<string, unknown>;
  const states = stateMapOf(conf.states);

  return {
    ...(typeof conf.defaultType === 'string' && conf.defaultType ? { defaultType: conf.defaultType } : {}),
    ...(states ? { states } : {}),
  };
}
