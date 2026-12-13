import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { sameIdentity } from '@platform/integrations/contract/common.js';
import { IntegrationError, isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubClient } from '../client.js';
import { DISABLE_AUTO_MERGE, ENABLE_AUTO_MERGE, identityOf, pullRequestsQuery, PULLS_PER_QUERY, type PullRequestNode } from '../code-nodes.js';
import type { Repo } from '../shared.js';

// What GithubCode (code.ts) reads of several pull requests at once, and
// how it turns auto-merge on and off.

// The pull requests of a repo by number, in as few queries as fit; one
// that isn't a pull request is left out.
export async function pullRequestNodes(client: GithubClient, repo: Repo, numbers: number[]): Promise<Map<number, PullRequestNode>> {
  const nodes = new Map<number, PullRequestNode>();

  for (let start = 0; start < numbers.length; start += PULLS_PER_QUERY) {
    const chunk = numbers.slice(start, start + PULLS_PER_QUERY);
    const variables: Record<string, unknown> = { owner: repo.owner, name: repo.name };
    chunk.forEach((n, i) => (variables[`n${i}`] = n));

    const data = await client.graphql<{ repository: Record<string, PullRequestNode | null> | null }>(pullRequestsQuery(chunk.length), variables, {
      missingOk: true,
    });
    if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    chunk.forEach((n, i) => {
      const node = data.repository![`p${i}`];
      if (node) nodes.set(n, node);
    });
  }

  return nodes;
}

// On as `as` (already on by them: nothing), or off with null.
export async function setAutoMerge(client: GithubClient, ref: ExternalRef, node: PullRequestNode, as: IdentityRef | null, mergeMethod: string): Promise<void> {
  if (node.state !== 'OPEN') throw new IntegrationError('conflict', `${ref.id} no está abierto`);

  const enabledBy = node.autoMergeRequest ? identityOf(node.autoMergeRequest.enabledBy) : null;
  if (!as) {
    if (node.autoMergeRequest) await client.graphql(DISABLE_AUTO_MERGE, { pullRequestId: node.id });
    return;
  }
  if (node.autoMergeRequest && sameIdentity(enabledBy, as)) return;

  try {
    await client.graphql(ENABLE_AUTO_MERGE, { pullRequestId: node.id, mergeMethod: mergeMethod.toUpperCase() });
  } catch (error) {
    // Nothing to wait for: GitHub wants it merged now, not later.
    if (isIntegrationError(error, 'invalid') && /clean status/i.test(error.message)) {
      throw new IntegrationError('conflict', `${ref.id} se puede mergear ya: no hay nada que esperar para el auto-merge`, { cause: error });
    }
    throw error;
  }
}
