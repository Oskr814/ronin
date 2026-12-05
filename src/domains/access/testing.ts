import type { Member, Team } from './types.js';
import { setDefaultRole, withMember } from './team-store.js';

// For tests: the team as given, written person by person.
export async function seedTeam(team: { people?: Record<string, Member>; workspaceDefaults?: Team['workspaceDefaults'] }): Promise<void> {
  for (const [login, member] of Object.entries(team.people ?? {}))
    await withMember(
      login,
      (m) => {
        Object.assign(m, structuredClone(member));
      },
      { create: true },
    );
  for (const [slug, role] of Object.entries(team.workspaceDefaults ?? {})) await setDefaultRole(slug, role);
}
