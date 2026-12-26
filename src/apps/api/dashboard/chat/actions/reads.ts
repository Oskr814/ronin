import { visibleRepos } from '@domains/access/visible.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { findIssues } from '@platform/integrations/registry/find-issues.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { isTrackerKey } from '@platform/actions/catalog/chat.js';
import { filesIn } from './repo-files.js';
import { readChecks } from './checks.js';
import { readFindings } from './findings.js';
import { readMeeting, readRuns } from './records.js';
import { readRequests } from './read-requests.js';
import { readModels } from './run-models.js';
import { rootBranchOf } from '@apps/api/dashboard/items/actions/branches.js';
import { filesContext, itemContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Discussion } from '@apps/api/dashboard/items/types.js';

// What a session of the chat reads beyond its folder (#959, `read.*`):
// another issue or PR and its diff, which repositories there are, and the
// files of another one. The
// API reads it with the access of who wrote the message (personOf), through
// the same reads as the page: an item or a repository they don't see in
// ronin is one that isn't there. Nothing here writes.

export const READ_ACTIONS = new Set([
  'read.item',
  'read.diff',
  'read.checks',
  'read.findings',
  'read.file',
  'read.issues',
  'read.repos',
  'read.files',
  'read.runs',
  'read.meeting',
  'read.requests',
  'read.models',
]);

export const isReadAction = (name: string) => READ_ACTIONS.has(name);

// tone: keep, an answer to the agent.
export const NOT_SEEN = 'Ese issue o pull request no existe, o quien te escribió no lo ve en ronin.';
// tone: keep, an answer to the agent.
export const REPO_NOT_SEEN = 'Ese repositorio no está en ronin, o quien te escribió no lo ve.';
// tone: keep, an answer to the agent.
export const WORK_NOT_SEEN = 'Ese issue no está en el tracker de los workspaces que ve quien te escribió.';
// tone: keep, an answer to the agent.
export const NO_TRACKER = 'Los workspaces que ve quien te escribió no tienen Jira ni Linear: sus issues son de GitHub y van como #27.';

const MAX_BODY = 12_000;
const MAX_COMMENT = 2_000;
const MAX_COMMENTS = 30;
const MAX_TEXT = 60_000;

const cropped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[…recortado]` : text);

// `#27` is of the conversation's repository.
const itemId = (given: unknown, repo: string) => {
  const ref = String(given ?? '');

  return ref.startsWith('#') ? `${repo}${ref}` : ref;
};

const said = (c: { author: string; body: string; createdAt?: string }) => ({ author: c.author, at: c.createdAt ?? '', body: cropped(c.body, MAX_COMMENT) });

function discussionOf(d: Discussion) {
  return {
    number: d.number,
    title: d.title,
    state: d.state,
    url: d.url,
    author: d.author,
    body: cropped(d.body, MAX_BODY),
    comments: d.comments.slice(-MAX_COMMENTS).map(said),
    ...(d.baseRefName ? { base: d.baseRefName, head: d.headRefName ?? '' } : {}),
    ...(d.isDraft !== undefined ? { draft: d.isDraft } : {}),
    ...(d.reviewDecision ? { reviewDecision: d.reviewDecision } : {}),
    ...(d.reviews?.length ? { reviews: d.reviews.map((r) => ({ author: r.author, state: r.state, body: cropped(r.body, MAX_COMMENT) })) } : {}),
    ...(d.threads?.length ? { threads: d.threads.map((t) => ({ path: t.path, line: t.line, resolved: t.isResolved, comments: t.comments.map(said) })) } : {}),
    ...(d.files ? { files: d.files, changedFiles: d.changedFiles ?? d.files.length } : {}),
  };
}

async function readItem(person: Person, id: string) {
  const ctx = await itemContext(person.access, id);
  if (!ctx) return { why: NOT_SEEN };

  const { issue, pr, work } = ctx.detail;

  return {
    result: {
      item: id,
      ...(issue ? { issue: discussionOf(issue) } : {}),
      ...(work
        ? {
            work: {
              tracker: work.tracker,
              key: work.key,
              title: work.title,
              state: work.stateName,
              url: work.url,
              body: cropped(work.body, MAX_BODY),
              comments: work.comments.slice(-MAX_COMMENTS).map(said),
            },
          }
        : {}),
      ...(pr ? { pr: discussionOf(pr) } : {}),
    },
  };
}

// An issue of a workspace's tracker by its key (#1124, `SAN-39`): in the
// trackers of the workspaces whose repositories the person sees, the
// conversation's first. Read with the connection's account, as the page of
// a tracker's issue is: what limits it is which workspaces the person sees.
async function readWork(person: Person, key: string, repo: string) {
  const repos = (await visibleRepos(person.access)).map((r) => r.productRepo).sort((a, b) => Number(b === repo) - Number(a === repo));
  const tried = new Set<string>();
  for (const name of repos) {
    const tracker = await issuesOf(name).catch(() => null);
    if (!tracker || tracker.integration === 'github' || tried.has(tracker.connectionId)) continue;
    tried.add(tracker.connectionId);

    const work = (await tracker.issues.search(key, { first: 5 })).find((w) => w.key.toLowerCase() === key.toLowerCase());
    if (!work) continue;

    const [comments, children] = await Promise.all([tracker.issues.comments(work.ref, { last: MAX_COMMENTS }), tracker.issues.children?.(work.ref) ?? []]);

    return {
      result: {
        item: work.key,
        work: {
          tracker: tracker.integration,
          key: work.key,
          title: work.title,
          state: work.stateName,
          assignee: work.assignee?.login ?? null,
          url: work.url,
          body: cropped(work.body, MAX_BODY),
          comments: comments.map((c) => said({ author: c.author ?? '', body: c.body, createdAt: c.createdAt.toISOString() })),
          ...(children.length
            ? { children: children.map((c) => ({ key: c.key, title: c.title, state: c.stateName, assignee: c.assignee?.login ?? null, url: c.url })) }
            : {}),
        },
      },
    };
  }

  return { why: tried.size ? WORK_NOT_SEEN : NO_TRACKER };
}

async function readDiff(person: Person, id: string, path: string | undefined) {
  const read = await filesContext(person.access, id);
  if (!read) return { why: `${NOT_SEEN} O no tiene un pull request.` };

  const files = read.files.files.filter((f) => !path || f.path === path);
  // tone: keep, an answer to the agent.
  if (path && !files.length) return { why: `El pull request #${read.prNumber} no cambia ${path}.` };

  const diff = files.map((f) => `diff --git a/${f.previousPath ?? f.path} b/${f.path}\n${f.patch ?? '(sin diff: binario o demasiado grande)'}`).join('\n');

  return {
    result: {
      pr: read.prNumber,
      head: read.files.headSha,
      files: files.map((f) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions })),
      diff: cropped(diff, MAX_TEXT),
    },
  };
}

const repoSeen = async (person: Person, given: unknown) =>
  (await visibleRepos(person.access)).find((r) => r.productRepo.toLowerCase() === String(given).toLowerCase());

// With the connection's account, as readWork: what limits it is which repositories the person sees.
async function searchIssues(person: Person, input: Record<string, unknown>, repo: string) {
  const entry = await repoSeen(person, input.repo ?? repo);
  if (!entry) return { why: REPO_NOT_SEEN };

  try {
    return { result: { repo: entry.productRepo, ...(await findIssues(entry.productRepo, String(input.query))) } };
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'not_found') return { why: error.message };
    throw error;
  }
}

// The ones the person sees, read now: one added a moment ago is there (#1161).
async function readRepos(person: Person, repo: string) {
  const repos = await visibleRepos(person.access);

  return {
    result: { repos: repos.map((r) => ({ repo: r.productRepo, base: rootBranchOf(r), ...(r.productRepo === repo ? { thisConversation: true } : {}) })) },
  };
}

async function readFiles(person: Person, input: Record<string, unknown>) {
  const entry = await repoSeen(person, input.repo);
  if (!entry) return { why: REPO_NOT_SEEN };

  return filesIn(entry, { path: input.path as string | undefined, search: input.search as string | undefined });
}

async function readFile(person: Person, input: Record<string, unknown>) {
  const entry = await repoSeen(person, input.repo);
  if (!entry) return { why: REPO_NOT_SEEN };

  const path = String(input.path);
  const ref = typeof input.ref === 'string' ? input.ref : rootBranchOf(entry);
  const repo = await codeOf(entry.productRepo);
  try {
    const text = await repo.code.fileAt(repo.project, ref, path);

    return { result: { repo: entry.productRepo, ref, path, text: cropped(text, MAX_TEXT) } };
  } catch (error) {
    // tone: keep, an answer to the agent.
    if (error instanceof IntegrationError && error.code === 'not_found') return { why: `${path} no está en ${entry.productRepo} (${ref}).` };
    throw error;
  }
}

// What it read, or why not.
export async function readFor(
  person: Person,
  row: Pick<ChatAction, 'name' | 'repo' | 'item' | 'input'>,
): Promise<{ result: Record<string, unknown> } | { why: string }> {
  switch (row.name) {
    case 'read.item':
      return isTrackerKey(String(row.input.item)) ? readWork(person, String(row.input.item), row.repo) : readItem(person, itemId(row.input.item, row.repo));
    case 'read.diff':
      return readDiff(person, itemId(row.input.item, row.repo), typeof row.input.path === 'string' ? row.input.path : undefined);
    case 'read.checks':
      return readChecks(person, itemId(row.input.item, row.repo));
    case 'read.findings':
      return readFindings(person, itemId(row.input.item, row.repo));
    case 'read.issues':
      return searchIssues(person, row.input, row.repo);
    case 'read.runs':
      return readRuns(person, row.input.item === undefined ? row.item : itemId(row.input.item, row.repo), row.input.run as string | undefined);
    case 'read.meeting':
      return readMeeting(person, row.input.meeting as string | undefined);
    case 'read.requests':
      return readRequests(person, row.input.request as string | undefined);
    case 'read.models':
      return readModels(person, typeof row.input.repo === 'string' ? row.input.repo : row.repo);
    case 'read.repos':
      return readRepos(person, row.repo);
    case 'read.files':
      return readFiles(person, row.input);
    default:
      return readFile(person, row.input);
  }
}
