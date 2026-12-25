import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type {
  ChangeCommit,
  ChangedFile,
  ChangedFileStatus,
  ChangeFiles,
  ChangeFilter,
  ChangeTexts,
  ChangeTextsOptions,
  FileTree,
  ListedChange,
} from '@platform/integrations/contract/code-content.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { identityOf } from '../code-nodes.js';
import { repoOf } from '../shared.js';
import type { GithubCodeCore } from './core.js';
import { CHANGE_TEXTS, CHANGES_LIST, CHANGES_PER_PAGE, type Connection, type ListedNode, type TextNode } from './queries.js';

// What a pull request carries, and the lists of them (#970,
// contract/code-content.ts), with the connection's own credential.

const DEFAULT_FIRST = 100;

// GitHub lists at most this many files of a pull request.
const MAX_FILES = 3000;

const STATES = { open: ['OPEN'], closed: ['CLOSED'], merged: ['MERGED'], all: null } as const;

interface RestFile {
  filename: string;
  previous_filename?: string | null;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  patch?: string | null;
}

function fileOf(f: RestFile): ChangedFile {
  return {
    path: f.filename,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    ...(f.previous_filename ? { previousPath: f.previous_filename } : {}),
    ...(f.patch ? { patch: f.patch } : {}),
  };
}

// By pages of CHANGES_PER_PAGE until `first` pass the filters GitHub
// doesn't take (a branch's prefix, the author).
export async function listChanges(core: GithubCodeCore, project: ProjectRef, filter: ChangeFilter = {}): Promise<ListedChange[]> {
  const repo = repoOf(project.repo);
  const first = filter.first ?? DEFAULT_FIRST;
  const listed: ListedChange[] = [];
  let after: string | null = null;

  do {
    const data: { repository: { pullRequests: Connection<ListedNode> } | null } = await core.client.graphql(CHANGES_LIST, {
      owner: repo.owner,
      name: repo.name,
      states: STATES[filter.state ?? 'open'],
      base: filter.base ?? null,
      head: filter.branch ?? null,
      first: CHANGES_PER_PAGE,
      after,
    });
    if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    const page = data.repository.pullRequests;
    for (const node of page.nodes) {
      if (filter.branchPrefix !== undefined && !node.headRefName.startsWith(filter.branchPrefix)) continue;
      if (filter.branchMatch && !filter.branchMatch(node.headRefName)) continue;
      if (filter.author !== undefined && identityOf(node.author)?.id !== filter.author.id) continue;

      listed.push({
        ...core.view(repo, node),
        closes: node.closingIssuesReferences.nodes.map((i) => `${i.repository.nameWithOwner}#${i.number}`),
        mergeCommitSha: node.mergeCommit?.oid ?? null,
      });
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after && listed.length < first);

  return listed.slice(0, first);
}

// GitHub's most per page: these nodes are light.
const TEXTS_PER_PAGE = 100;

// The last changed first, until one older than `since`.
export async function changeTexts(core: GithubCodeCore, project: ProjectRef, opts: ChangeTextsOptions): Promise<ChangeTexts> {
  const repo = repoOf(project.repo);
  const changes: ChangeTexts['changes'] = [];
  let after: string | null = null;

  do {
    const data: { repository: { pullRequests: Connection<TextNode> } | null } = await core.client.graphql(CHANGE_TEXTS, {
      owner: repo.owner,
      name: repo.name,
      states: STATES[opts.state ?? 'all'],
      first: TEXTS_PER_PAGE,
      after,
    });
    if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    const page = data.repository.pullRequests;
    const fresh = page.nodes.filter((n) => !opts.since || Date.parse(n.updatedAt) >= opts.since.getTime());
    changes.push(...fresh.map((n) => textOf(n)));
    after = page.pageInfo.hasNextPage && fresh.length === page.nodes.length ? page.pageInfo.endCursor : null;
  } while (after && changes.length < opts.first);

  return { changes: changes.slice(0, opts.first), more: after !== null || changes.length > opts.first };
}

const textOf = (n: TextNode): ChangeTexts['changes'][number] => ({
  number: n.number,
  title: n.title,
  body: n.body ?? '',
  branch: n.headRefName,
  url: n.url,
  state: n.state === 'MERGED' ? 'merged' : n.state === 'CLOSED' ? 'closed' : 'open',
  draft: n.isDraft,
  headSha: n.headRefOid,
  author: identityOf(n.author),
  createdAt: new Date(n.createdAt),
  updatedAt: new Date(n.updatedAt),
  closes: n.closingIssuesReferences.nodes.map((i) => `${i.repository.nameWithOwner}#${i.number}`),
});

export async function changeFiles(core: GithubCodeCore, ref: ExternalRef): Promise<ChangeFiles> {
  const { repo, number } = core.parseRef(ref);
  const [pull, files] = await Promise.all([
    core.restPull(core.client, repo, number),
    core.client.paginate<RestFile>(`/repos/${repo.fullName}/pulls/${number}/files`),
  ]);

  const author = pull.user ? { id: String(pull.user.id), login: pull.user.login } : null;

  return { headSha: pull.head.sha, baseSha: pull.base.sha, author, files: files.map(fileOf), truncated: files.length >= MAX_FILES };
}

export async function changeCommits(core: GithubCodeCore, ref: ExternalRef): Promise<ChangeCommit[]> {
  const { repo, number } = core.parseRef(ref);
  type Raw = { sha: string; author: { id: number; login: string } | null; commit: { message: string; author: { name: string; date: string } | null } };
  const raw = await core.client.paginate<Raw>(`/repos/${repo.fullName}/pulls/${number}/commits`);

  return raw.map((c) => ({
    sha: c.sha,
    subject: c.commit.message.split('\n')[0]!,
    author: c.author ? { id: String(c.author.id), login: c.author.login } : null,
    authorName: c.commit.author?.name ?? c.author?.login ?? '',
    at: c.commit.author?.date ? new Date(c.commit.author.date) : null,
  }));
}

// GitHub gives the first 300 files of a commit.
export async function commitFiles(core: GithubCodeCore, project: ProjectRef, sha: string): Promise<ChangedFile[]> {
  const repo = repoOf(project.repo);
  const { data } = await core.client.rest<{ files?: RestFile[] }>('GET', `/repos/${repo.fullName}/commits/${encodeURIComponent(sha)}`);

  return (data.files ?? []).map(fileOf);
}

// From one commit to a later one (#955), as GitHub's compare gives it: the
// first 300 files, against where the two meet.
export async function compareFiles(core: GithubCodeCore, project: ProjectRef, from: string, to: string): Promise<ChangedFile[]> {
  const repo = repoOf(project.repo);
  const range = `${encodeURIComponent(from)}...${encodeURIComponent(to)}`;
  const { data } = await core.client.rest<{ files?: RestFile[] }>('GET', `/repos/${repo.fullName}/compare/${range}`);

  return (data.files ?? []).map(fileOf);
}

// The contents API gives a file up to 1 MB in base64; a bigger one comes
// without them, and is read raw. A path with `..` would be another address of
// GitHub's API, another repository's too: it's no file.
export async function fileAt(core: GithubCodeCore, project: ProjectRef, sha: string, path: string): Promise<string> {
  const repo = repoOf(project.repo);
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new IntegrationError('not_found', `GitHub: ${path} no es un archivo en ${sha}`);

  const at = `/repos/${repo.fullName}/contents/${parts.map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(sha)}`;
  const { data } = await core.client.rest<{ type?: string; encoding?: string; content?: string } | unknown[]>('GET', at);
  if (Array.isArray(data) || data.type !== 'file') throw new IntegrationError('not_found', `GitHub: ${path} no es un archivo en ${sha}`);
  if (data.encoding === 'base64' && data.content !== undefined) return Buffer.from(data.content, 'base64').toString('utf8');

  return core.client.text(at);
}

// Every file at a commit, in one read: GitHub cuts it past 100,000 entries or
// 7 MB, and says so.
export async function treeAt(core: GithubCodeCore, project: ProjectRef, sha: string): Promise<FileTree> {
  const repo = repoOf(project.repo);
  const { data } = await core.client.rest<{ tree?: { path: string; type: string; size?: number }[]; truncated?: boolean }>(
    'GET',
    `/repos/${repo.fullName}/git/trees/${encodeURIComponent(sha)}?recursive=1`,
  );

  return {
    files: (data.tree ?? []).filter((e) => e.type === 'blob').map((e) => ({ path: e.path, size: e.size ?? null })),
    more: Boolean(data.truncated),
  };
}
