import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import type { GithubClient } from '../client.js';
import type { PullRequestNode, RestPull } from '../code-nodes.js';
import type { Repo } from '../shared.js';

// What the parts of GithubCode in this folder use of it (code.ts): its
// clients, how it reads a ref and a pull request, and the approval rule.
export interface GithubCodeCore {
  readonly connectionId: string;
  // The connection's own credential.
  readonly client: GithubClient;
  // A person's own client, or with null the connection's.
  clientOf(as: IdentityRef | null): Promise<GithubClient>;
  parseRef(ref: ExternalRef): { repo: Repo; number: number };
  mustBePerson(as: IdentityRef | null, what: string): void;
  view(repo: Repo, node: PullRequestNode): ExternalChange;
  restPull(client: GithubClient, repo: Repo, number: number): Promise<RestPull>;
}

// The refs of what's in a pull request: a comment of its conversation is
// GitHub's id (as code.ts's comment writes it), one on the diff
// `review-comment:<id>`, a review `review:<id>` and a thread
// `thread:<node id>`. The two comment id spaces aren't the same thing.
export const REVIEW_COMMENT = 'review-comment:';
export const REVIEW = 'review:';
export const THREAD = 'thread:';

export function partRef(core: GithubCodeCore, kind: 'comment' | 'review' | 'thread', id: string, url?: string | null): ExternalRef {
  return { connectionId: core.connectionId, kind, id, ...(url ? { url } : {}) };
}

// The id GitHub knows a part by, if the ref is of that kind of this connection.
export function idOf(core: GithubCodeCore, ref: ExternalRef, kind: string, prefix: string): string | null {
  if (ref.connectionId !== core.connectionId || ref.kind !== kind || !ref.id.startsWith(prefix)) return null;

  return ref.id.slice(prefix.length) || null;
}
