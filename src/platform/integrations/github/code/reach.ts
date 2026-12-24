import type { ProjectRef } from '@platform/integrations/contract/code.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { repoOf } from '../shared.js';
import type { GithubCodeCore } from './core.js';

// Whom a mention reaches (#1198): GitHub notifies who can read the
// repository, and says nothing of the rest. In a public one, anybody with an
// account has the `read` permission.

export async function unreachable(core: GithubCodeCore, project: ProjectRef, logins: string[]): Promise<string[]> {
  const repo = repoOf(project.repo);
  const reads = await Promise.all(logins.map((login) => canRead(core, repo.fullName, login)));

  return logins.filter((_, i) => !reads[i]);
}

async function canRead(core: GithubCodeCore, repo: string, login: string): Promise<boolean> {
  try {
    const { data } = await core.client.rest<{ permission: string }>('GET', `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);

    return data.permission !== 'none';
  } catch (error) {
    // No such account.
    if (isIntegrationError(error, 'not_found')) return false;

    throw error;
  }
}
