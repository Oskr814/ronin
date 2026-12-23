import { isIntegrationError } from '../contract/errors.js';
import { fetchTransport, LinearClient, type LinearTransport } from './client.js';

// A key against Linear (#501, Ajustes → Workspaces → Linear): whose it
// is, its organization and its teams, in one call. What doesn't answer says
// why, in words.
export interface LinearCheck {
  ok: boolean;
  error?: string;
  user?: string;
  org?: { name: string; urlKey: string };
  teams?: Array<{ id: string; key: string; name: string }>;
}

const CHECK = 'query RoninCheck { viewer { name } organization { name urlKey } teams(first: 100) { nodes { id key name } } }';

export async function checkLinearKey(key: string, transport: LinearTransport = fetchTransport(key)): Promise<LinearCheck> {
  try {
    const data = await new LinearClient(transport).request<{
      viewer: { name: string };
      organization: { name: string; urlKey: string };
      teams: { nodes: Array<{ id: string; key: string; name: string }> };
    }>('RoninCheck', CHECK);

    return { ok: true, user: data.viewer.name, org: data.organization, teams: data.teams.nodes };
  } catch (error) {
    return { ok: false, error: isIntegrationError(error, 'unauthorized') ? 'Linear no reconoce la key' : (error as Error).message };
  }
}
