import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { MergeOptions } from '@platform/integrations/contract/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubMergeMethod } from '../code.js';
import type { GithubCodeCore } from './core.js';

// Merging a pull request (#970): with a person's own token, so GitHub
// records who merged and its branch rules judge that person; with null,
// the connection's, for what ronin merges once its approval gate let it.
//
// GitHub's REST merge lets whoever may skip the branch rules (an admin, an
// App in a ruleset's bypass list) merge a blocked pull request without
// saying so. Like `gh pr merge` without `--admin`, a blocked one
// (`mergeable_state: blocked`) is a conflict unless `overrideRules` asks
// for that.
export async function merge(core: GithubCodeCore, method: GithubMergeMethod, ref: ExternalRef, as: IdentityRef | null, opts: MergeOptions = {}): Promise<void> {
  const { repo, number } = core.parseRef(ref);
  if (as) core.mustBePerson(as, 'mergear');

  const client = await core.clientOf(as);
  const pull = await core.restPull(client, repo, number);
  if (pull.merged) return;
  if (pull.state !== 'open') throw new IntegrationError('conflict', `${ref.id} está cerrado`);
  if (pull.mergeable_state === 'blocked' && !opts.overrideRules) {
    throw new IntegrationError('conflict', `${ref.id}: las reglas de la rama ${pull.base.ref} todavía no dejan mergearlo`);
  }

  await client.rest('PUT', `/repos/${repo.fullName}/pulls/${number}/merge`, {
    merge_method: method,
    ...(opts.expectedHeadSha !== undefined ? { sha: opts.expectedHeadSha } : {}),
  });
}
