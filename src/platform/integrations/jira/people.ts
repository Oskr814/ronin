import type { JiraClient } from './client.js';
import type { JiraUser } from './types.js';

type AssignableUser = JiraUser & { active?: boolean; accountType?: string };

const PAGE = 100;
// What JIRA lets one read of a search like this.
const MAX = 1000;

// The people an issue of the project can be assigned to (#1371), by name.
// JIRA filters each page after cutting it, so a short one isn't the last:
// an empty one is.
export async function assignablePeople(client: JiraClient, project: string): Promise<Array<{ id: string; name: string }>> {
  const people = new Map<string, string>();

  for (let startAt = 0; startAt < MAX; startAt += PAGE) {
    const path = `/rest/api/3/user/assignable/search?project=${encodeURIComponent(project)}&startAt=${startAt}&maxResults=${PAGE}`;
    const page = await client.request<AssignableUser[]>('GET', path);
    if (!page.length) break;

    // Without the applications, which JIRA also lets be assigned.
    for (const user of page)
      if (user.active !== false && (user.accountType ?? 'atlassian') === 'atlassian') people.set(user.accountId, user.displayName ?? user.accountId);
  }

  return [...people].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
