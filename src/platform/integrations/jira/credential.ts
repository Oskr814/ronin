import { fetchTransport, JiraClient, siteOf, type JiraCredential, type JiraTransport } from './client.js';
import type { JiraUser } from './types.js';

// A JIRA connection's credential (#501): the site, and a person's e-mail
// and API token. The connection keeps it sealed as JSON
// (connections.credential_sealed); the site also goes in its config, to
// show it without opening the credential.

export function sealedJira(credential: JiraCredential): string {
  return JSON.stringify({ site: siteOf(credential.site), email: credential.email.trim(), token: credential.token.trim() });
}

export function openedJira(text: string | null): JiraCredential | null {
  if (!text) return null;
  try {
    const c = JSON.parse(text) as Partial<JiraCredential>;
    return typeof c.site === 'string' && typeof c.email === 'string' && typeof c.token === 'string' ? { site: c.site, email: c.email, token: c.token } : null;
  } catch {
    return null;
  }
}

// A site of JIRA Cloud: https://<name>.atlassian.net, nothing after it.
export function validSite(site: string): string | null {
  const s = siteOf(site);
  return /^https:\/\/[a-z0-9][a-z0-9-]*\.atlassian\.net$/i.test(s) ? s.toLowerCase() : null;
}

export interface JiraCheck {
  ok: boolean;
  // The token's person.
  account?: { id: string; name: string };
  // The projects it sees.
  projects?: Array<{ key: string; name: string }>;
  error?: string;
}

// Whether JIRA takes the credential, whose it is, and the projects it sees.
export async function checkJira(credential: JiraCredential, transport: JiraTransport = fetchTransport(credential)): Promise<JiraCheck> {
  const client = new JiraClient(transport);
  try {
    const me = await client.request<JiraUser>('GET', '/rest/api/3/myself');
    const projects: Array<{ key: string; name: string }> = [];
    for (let startAt = 0; startAt < 1000;) {
      const page = await client.request<{ values: Array<{ key: string; name: string }>; isLast?: boolean }>(
        'GET',
        `/rest/api/3/project/search?maxResults=100&startAt=${startAt}&orderBy=key`,
      );
      projects.push(...page.values.map((p) => ({ key: p.key, name: p.name })));
      if (page.isLast !== false || !page.values.length) break;
      startAt += page.values.length;
    }

    return { ok: true, account: { id: me.accountId, name: me.displayName ?? me.accountId }, projects };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'unauthorized') return { ok: false, error: 'JIRA no reconoce el correo y el token' };
    if (code === 'not_found') return { ok: false, error: 'Ese sitio de JIRA no existe' };
    return { ok: false, error: (error as Error).message };
  }
}
