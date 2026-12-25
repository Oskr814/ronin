import type { ProjectRef, Review } from '@platform/integrations/contract/code.js';
import type {
  ChangeCommit,
  ChangedFile,
  ChangeFiles,
  ChangeFilter,
  ChangeTexts,
  ChangeTextsOptions,
  FileTree,
  ListedChange,
} from '@platform/integrations/contract/code-content.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { FakeCode } from '../code.js';
import { treeDiff } from '../diff.js';
import type { StoredChange, StoredCommit } from './types.js';

// What a change of the fake code host carries (code.ts): its files against
// its base, its commits, a file at a commit, and the lists of changes.

const DEFAULT_FIRST = 100;

// «Closes #3», «fixes owner/repo#3»: the keywords a code host reads in a
// change's description to close a work when it merges.
const CLOSING_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/gi;

export function closesOf(change: { repo: string; body: string }): string[] {
  return [...new Set([...change.body.matchAll(CLOSING_RE)].map((m) => `${m[1] ?? change.repo}#${m[2]}`))];
}

// The latest review of each person, by their id.
export function latestReviews<R extends Review>(reviews: R[]): Map<string, R> {
  const latest = new Map<string, R>();
  for (const review of reviews) latest.set(review.author.id, review);

  return latest;
}

export function listChanges(fake: FakeCode, project: ProjectRef, filter: ChangeFilter = {}): ListedChange[] {
  fake.failures.check('listChanges');
  const state = filter.state ?? 'open';

  return [...fake.changes.values()]
    .filter((c) => c.repo === project.repo)
    .filter((c) => state === 'all' || c.state === state)
    .filter((c) => filter.base === undefined || c.base === filter.base)
    .filter((c) => filter.branch === undefined || c.branch === filter.branch)
    .filter((c) => filter.branchPrefix === undefined || c.branch.startsWith(filter.branchPrefix))
    .filter((c) => !filter.branchMatch || filter.branchMatch(c.branch))
    .filter((c) => filter.author === undefined || c.author?.id === filter.author.id)
    .sort((a, b) => b.seq - a.seq)
    .slice(0, filter.first ?? DEFAULT_FIRST)
    .map((c) => ({ ...fake.view(c), closes: closesOf(c), mergeCommitSha: c.mergeCommitSha }));
}

// The last changed first, in any state or only the open ones.
export function changeTexts(fake: FakeCode, project: ProjectRef, opts: ChangeTextsOptions): ChangeTexts {
  fake.failures.check('changeTexts');
  const all = [...fake.changes.values()]
    .filter((c) => c.repo === project.repo && (!opts.since || c.updatedAt >= opts.since) && (!opts.state || fake.view(c).state === opts.state))
    .sort((a, b) => b.seq - a.seq)
    .map((c) => {
      const { number, title, body, branch, url, state, draft, headSha, author, createdAt, updatedAt } = fake.view(c);

      return { number, title, body, branch, url, state, draft, headSha, author, createdAt, updatedAt, closes: closesOf(c) };
    });

  return { changes: all.slice(0, opts.first), more: all.length > opts.first };
}

function commitOf(fake: FakeCode, project: ProjectRef, sha: string): StoredCommit {
  const commit = fake.commits.get(sha);
  const inRepo = [...(fake.branches.get(project.repo)?.values() ?? [])].some((head) => ancestors(fake, head).has(sha));
  if (!commit || !inRepo) throw new IntegrationError('not_found', `no hay un commit ${sha} en ${project.repo}`);

  return commit;
}

function ancestors(fake: FakeCode, sha: string | undefined): Set<string> {
  const seen = new Set<string>();
  for (let at = sha; at && !seen.has(at); at = fake.commits.get(at)?.parent ?? undefined) seen.add(at);

  return seen;
}

// What the diff is against: the base's head, or the one it had when it merged.
function baseOf(fake: FakeCode, change: StoredChange): string {
  return change.mergedBase ?? fake.headOf(change.repo, change.base)!;
}

export function changeFiles(fake: FakeCode, change: StoredChange): ChangeFiles {
  const headSha = fake.headOf(change.repo, change.branch)!;
  const baseSha = baseOf(fake, change);
  const files = treeDiff(fake.commits.get(baseSha)?.tree ?? new Map(), fake.commits.get(headSha)?.tree ?? new Map());

  return { headSha, baseSha, author: change.author, files, truncated: false };
}

// From the head back to what the base already had, the oldest first.
export function changeCommits(fake: FakeCode, change: StoredChange): ChangeCommit[] {
  const base = ancestors(fake, baseOf(fake, change));
  const commits: StoredCommit[] = [];
  for (let at: string | null = fake.headOf(change.repo, change.branch)!; at && !base.has(at); at = fake.commits.get(at)?.parent ?? null) {
    commits.push(fake.commits.get(at)!);
  }

  return commits.reverse().map((c) => ({ sha: c.sha, subject: c.message.split('\n')[0]!, author: c.author, authorName: c.author?.login ?? '', at: c.at }));
}

export function commitFiles(fake: FakeCode, project: ProjectRef, sha: string): ChangedFile[] {
  const commit = commitOf(fake, project, sha);

  return treeDiff(commit.parent ? (fake.commits.get(commit.parent)?.tree ?? new Map()) : new Map(), commit.tree);
}

export function compareFiles(fake: FakeCode, project: ProjectRef, from: string, to: string): ChangedFile[] {
  return treeDiff(commitOf(fake, project, from).tree, commitOf(fake, project, to).tree);
}

export function treeAt(fake: FakeCode, project: ProjectRef, sha: string): FileTree {
  fake.failures.check('treeAt');

  const files = [...commitOf(fake, project, sha).tree].map(([path, text]) => ({ path, size: Buffer.byteLength(text) }));

  return { files: files.sort((a, b) => (a.path < b.path ? -1 : 1)), more: false };
}

export function fileAt(fake: FakeCode, project: ProjectRef, sha: string, path: string): string {
  fake.failures.check('fileAt');

  const text = commitOf(fake, project, sha).tree.get(path);
  if (text === undefined) throw new IntegrationError('not_found', `${path} no está en ${sha}`);

  return text;
}
