import type { SimGit } from './git.js';
import { SimHttpError } from './state-types.js';

// A pull request's merge in the simulator's git (#1018), as GitHub's
// merge button does it: the merge of the two trees, committed on the base
// with two parents (merge) or one (squash and rebase, as a single commit),
// and the base moved to it. A conflict leaves everything as it was.

export type SimMergeMethod = 'merge' | 'squash' | 'rebase';

export function mergeInGit(git: SimGit, fullName: string, base: string, head: string, method: SimMergeMethod, message: string): string {
  const baseSha = git.refs(fullName).get(base);
  const headSha = git.commitSha(fullName, head);
  if (!baseSha || !headSha) throw new SimHttpError(404, 'Not Found');

  const tree = git.mergeTree(fullName, baseSha, headSha);
  if (!tree) throw new SimHttpError(405, 'Pull Request is not mergeable');

  const parents = method === 'merge' ? [baseSha, headSha] : [baseSha];
  const sha = git.commitTree(fullName, tree, parents, message);

  git.updateRef(fullName, base, sha, baseSha);

  return sha;
}

// Whether the head merges into the base as it is now, as GitHub works out
// `mergeable` when a pull request is read: the same merge of the two trees,
// without committing it. null while either is missing.
export function mergeableInGit(git: SimGit, fullName: string, base: string, head: string): boolean | null {
  const baseSha = git.refs(fullName).get(base);
  const headSha = git.commitSha(fullName, head);
  if (!baseSha || !headSha) return null;

  return git.mergeTree(fullName, baseSha, headSha) !== null;
}
