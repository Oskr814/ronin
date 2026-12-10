import { activeRepo } from '../agents/repo-context.js';
import { parseRepo } from './rest.js';
import { ghApi, ghApiPages } from './gh-call.js';

// A PR's changed files as "Files changed" shows them (#111): each with its
// patch, which GitHub leaves out for a binary or too big a file. GitHub lists
// at most 3000.
export interface PrFile {
  path: string;
  previousPath?: string;
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  patch?: string;
}

// The paths a PR touches and whether each is new (#739), without patches.
export async function getPrFileStatuses(prNumber: number): Promise<Array<{ path: string; added: boolean }>> {
  const files = await ghApiPages<{ filename: string; status: string }>(`repos/${activeRepo().productRepo}/pulls/${prNumber}/files?per_page=100`);
  return files.map((f) => ({ path: f.filename, added: f.status === 'added' }));
}

// Only the paths a PR touches, without their patches (#412).
export async function getPrFileNames(prNumber: number): Promise<string[]> {
  const files = await ghApiPages<{ filename: string }>(`repos/${activeRepo().productRepo}/pulls/${prNumber}/files?per_page=100`);
  return files.map((f) => f.filename);
}

type RawFile = Omit<PrFile, 'path' | 'previousPath' | 'patch'> & { filename: string; previous_filename?: string | null; patch?: string | null };

const toPrFile = ({ filename, previous_filename: previousPath, patch, status, additions, deletions }: RawFile): PrFile => ({
  path: filename,
  status,
  additions,
  deletions,
  ...(previousPath ? { previousPath } : {}),
  ...(patch ? { patch } : {}),
});

// `prId`: its node id, which GraphQL's mutations on it take.
export async function getPrFiles(prNumber: number): Promise<{ prId: string; author: string; headSha: string; baseSha: string; files: PrFile[] }> {
  const path = `repos/${activeRepo().productRepo}/pulls/${prNumber}`;
  const [pr, rawFiles] = await Promise.all([
    ghApi(['api', path]).then((out) => JSON.parse(out) as { node_id: string; user: { login: string } | null; head: { sha: string }; base: { sha: string } }),
    ghApiPages<RawFile>(`${path}/files?per_page=100`),
  ]);

  return { prId: pr.node_id, author: pr.user?.login ?? '', headSha: pr.head.sha, baseSha: pr.base.sha, files: rawFiles.map(toPrFile) };
}

// A PR's commits, oldest first (#946): GitHub lists at most 250.
export interface PrCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export const MAX_PR_COMMITS = 250;

export async function getPrCommits(prNumber: number): Promise<PrCommit[]> {
  type Raw = { sha: string; author: { login: string } | null; commit: { message: string; author: { name: string; date: string } | null } };
  const raw = await ghApiPages<Raw>(`repos/${activeRepo().productRepo}/pulls/${prNumber}/commits?per_page=100`);

  return raw.map((c) => ({
    sha: c.sha,
    subject: c.commit.message.split('\n')[0]!,
    author: c.author?.login ?? c.commit.author?.name ?? '',
    date: c.commit.author?.date ?? '',
  }));
}

// What one commit changed, as "Files changed" shows a PR's: GitHub lists at most 300 files.
export async function getCommitFiles(sha: string): Promise<PrFile[]> {
  const out = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/commits/${sha}`])) as { files?: RawFile[] };

  return (out.files ?? []).map(toPrFile);
}

// A review thread where the diff puts it (#111): on a side and a line (or a
// range startLine..line), or on the whole file. `line` is null once the code
// under it changed (isOutdated); `originalLine` is where it was written.
export interface DiffThread {
  id: string;
  path: string;
  subject: 'line' | 'file';
  side: 'LEFT' | 'RIGHT';
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  url: string;
  comments: Array<{ id: number; author: string; body: string; createdAt: string; url: string }>;
}

const DIFF_THREADS_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path subjectType diffSide line startLine originalLine
          comments(first: 100) { nodes { databaseId author { login } body createdAt url } }
        }
      }
    }
  }
}`;

export async function getDiffThreads(prNumber: number): Promise<DiffThread[]> {
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  type Node = {
    id: string;
    isResolved: boolean;
    isOutdated: boolean;
    path: string;
    subjectType: 'LINE' | 'FILE';
    diffSide: 'LEFT' | 'RIGHT';
    line: number | null;
    startLine: number | null;
    originalLine: number | null;
    comments: { nodes: Array<{ databaseId: number; author: { login: string } | null; body: string; createdAt: string; url: string }> };
  };
  type Raw = { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Node[] } } } } };
  const threads: DiffThread[] = [];
  let after: string | null = null;
  do {
    const raw = JSON.parse(
      await ghApi([
        'api',
        'graphql',
        '-f',
        `query=${DIFF_THREADS_QUERY}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `repo=${repo}`,
        '-F',
        `number=${prNumber}`,
        ...(after ? ['-f', `after=${after}`] : []),
      ]),
    ) as Raw;
    const page = raw.data.repository.pullRequest.reviewThreads;
    for (const t of page.nodes) {
      if (t.comments.nodes.length === 0) continue;
      threads.push({
        id: t.id,
        path: t.path,
        subject: t.subjectType === 'FILE' ? 'file' : 'line',
        side: t.diffSide,
        line: t.line,
        startLine: t.startLine,
        originalLine: t.originalLine,
        isResolved: t.isResolved,
        isOutdated: t.isOutdated,
        url: t.comments.nodes[0].url,
        comments: t.comments.nodes.map((c) => ({ id: c.databaseId, author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt, url: c.url })),
      });
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return threads;
}

// A file's text at a commit, for the lines around a diff's hunks.
export async function getFileAt(sha: string, path: string): Promise<string> {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return ghApi(['api', `repos/${activeRepo().productRepo}/contents/${encoded}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw']);
}
