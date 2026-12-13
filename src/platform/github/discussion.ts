import { activeRepo } from '../agents/repo-context.js';
import { parseRepo } from './rest.js';
import { gh, ghApi } from './gh-call.js';
import { getIssueState } from './issues.js';

// An issue or PR as the dashboard's item page shows it (#85): its body and
// its general comments, oldest first. A PR adds its branches, whether it
// merges cleanly, its reviews and its review threads (the inline comments).
export interface Discussion {
  number: number;
  title: string;
  body: string;
  author: string;
  createdAt: string;
  url: string;
  state: string;
  // A closed issue's: COMPLETED or NOT_PLANNED.
  stateReason?: string;
  // A PR's.
  isDraft?: boolean;
  labels: string[];
  comments: Array<{ author: string; body: string; createdAt: string; url: string }>;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  baseRefName?: string;
  headRefName?: string;
  // Only the ones that say something: a body, or a decision. GitHub makes an
  // empty review for every batch of inline comments; those are in `threads`.
  reviews?: Array<{ author: string; body: string; state: string; submittedAt: string }>;
  threads?: DiscussionThread[];
  // A PR's: GitHub's verdict, and where each reviewer stands (their latest
  // approval or request for changes still standing). Kept on an issue's page,
  // which leaves its PR's reviews out.
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  decisions?: Array<{ author: string; state: 'APPROVED' | 'CHANGES_REQUESTED' }>;
  // A PR's: the paths it changes (GitHub gives the first 100), to tell which
  // app of ronin.app.json it's about.
  files?: string[];
  // A PR's: how many files it changes, all of them (the page's Archivos tab
  // says it before reading them, #656).
  changedFiles?: number;
  // A PR's: ronin's auto-merge is on. The model's (#970), added by the
  // dashboard (items/service/context.ts), never read from the label.
  autoMerge?: boolean;
}

// Each reviewer's latest decision, in the order they took it: a later
// comment-only review leaves it standing, a dismissal takes it away.
export function reviewerDecisions(reviews: Array<{ author: string; state: string; submittedAt: string }>): NonNullable<Discussion['decisions']> {
  const latest = new Map<string, { state: string; at: string }>();
  for (const r of [...reviews].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))) {
    if (!r.author || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;
    latest.delete(r.author);
    latest.set(r.author, { state: r.state, at: r.submittedAt });
  }
  return [...latest].flatMap(([author, { state }]) => (state === 'APPROVED' || state === 'CHANGES_REQUESTED' ? [{ author, state }] : []));
}

export interface DiscussionThread {
  path: string | null;
  // On the current head; null once the code under it changed (isOutdated).
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  url: string;
  comments: Array<{ author: string; body: string; createdAt: string; url: string }>;
}

const DISCUSSION_THREADS_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes {
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: 50) { nodes { author { login } body createdAt url } }
        }
      }
    }
  }
}`;

async function getDiscussionThreads(prNumber: number): Promise<DiscussionThread[]> {
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  type Raw = {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: Array<{
              isResolved: boolean;
              isOutdated: boolean;
              path: string | null;
              line: number | null;
              originalLine: number | null;
              comments: { nodes: Array<{ author: { login: string } | null; body: string; createdAt: string; url: string }> };
            }>;
          };
        };
      };
    };
  };
  const raw = JSON.parse(
    await ghApi(['api', 'graphql', '-f', `query=${DISCUSSION_THREADS_QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${prNumber}`]),
  ) as Raw;
  return raw.data.repository.pullRequest.reviewThreads.nodes
    .filter((t) => t.comments.nodes.length > 0)
    .map((t) => ({
      path: t.path,
      line: t.line ?? t.originalLine,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      url: t.comments.nodes[0].url,
      comments: t.comments.nodes.map((c) => ({ author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt, url: c.url })),
    }));
}

export async function getDiscussion(kind: 'issue' | 'pr', number: number): Promise<Discussion> {
  const fields =
    'number,title,body,author,createdAt,url,state,labels,comments' +
    (kind === 'pr' ? ',mergeable,baseRefName,headRefName,reviews,isDraft,reviewDecision,files,changedFiles' : '');
  type Raw = Omit<Discussion, 'author' | 'comments' | 'body' | 'labels' | 'reviews' | 'threads' | 'reviewDecision' | 'decisions' | 'files'> & {
    files?: Array<{ path: string }>;
    reviewDecision?: Discussion['reviewDecision'] | null;
    body: string | null;
    author: { login: string } | null;
    labels: Array<{ name: string }>;
    comments: Array<{ author: { login: string } | null; body: string; createdAt: string; url: string }>;
    reviews?: Array<{ author: { login: string } | null; body: string; state: string; submittedAt: string }>;
  };
  const [raw, threads] = await Promise.all([
    gh([kind, 'view', String(number), '--json', fields]).then((out) => JSON.parse(out) as Raw),
    kind === 'pr' ? getDiscussionThreads(number) : undefined,
  ]);
  const { reviews, reviewDecision, files, ...rest } = raw;
  const all = reviews?.map((r) => ({ author: r.author?.login ?? '', body: r.body, state: r.state, submittedAt: r.submittedAt }));
  // How a closed issue closed, which this gh can't say (#129).
  const stateReason = kind === 'issue' && raw.state === 'CLOSED' ? (await getIssueState(number).catch(() => undefined))?.stateReason : undefined;
  return {
    ...rest,
    ...(stateReason ? { stateReason } : {}),
    ...(all
      ? { reviews: all.filter((r) => r.body.trim() || ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)), decisions: reviewerDecisions(all) }
      : {}),
    ...(kind === 'pr' ? { reviewDecision: reviewDecision ?? '' } : {}),
    ...(threads ? { threads } : {}),
    ...(files ? { files: files.map((f) => f.path) } : {}),
    body: raw.body ?? '',
    author: raw.author?.login ?? '',
    labels: raw.labels.map((l) => l.name),
    comments: raw.comments.map((c) => ({ author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt, url: c.url })),
  };
}

// An item's page in one query (#368): its issue and its PR, each as
// getDiscussion reads it, which took a `gh issue view`, a `gh pr view`, the
// PR's threads and, for a closed issue, how it closed — two processes and up
// to four calls. Its last MAX_PAGE_COMMENTS comments, which is what the page
// shows.
const MAX_PAGE_COMMENTS = 50;

const DISCUSSION_FIELDS = `number title body createdAt url state author { login } labels(first: 100) { nodes { name } }
      comments(last: ${MAX_PAGE_COMMENTS}) { nodes { author { login } body createdAt url } }`;

const ITEM_DISCUSSIONS_QUERY = `
query($owner: String!, $repo: String!, $issue: Int!, $pr: Int!, $withIssue: Boolean!, $withPr: Boolean!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $issue) @include(if: $withIssue) { ${DISCUSSION_FIELDS} stateReason }
    pullRequest(number: $pr) @include(if: $withPr) {
      ${DISCUSSION_FIELDS}
      mergeable baseRefName headRefName isDraft reviewDecision changedFiles
      reviews(last: 100) { nodes { author { login } body state submittedAt } }
      files(first: 100) { nodes { path } }
      reviewThreads(first: 100) { nodes { isResolved isOutdated path line originalLine comments(first: 50) { nodes { author { login } body createdAt url } } } }
    }
  }
}`;

type RawLogin = { login: string } | null;

type RawDiscussionComment = { author: RawLogin; body: string; createdAt: string; url: string };

interface RawItemDiscussion {
  number: number;
  title: string;
  body: string | null;
  createdAt: string;
  url: string;
  state: string;
  author: RawLogin;
  labels: { nodes: Array<{ name: string }> };
  comments: { nodes: RawDiscussionComment[] };
  stateReason?: string | null;
  mergeable?: Discussion['mergeable'];
  baseRefName?: string;
  headRefName?: string;
  isDraft?: boolean;
  reviewDecision?: Discussion['reviewDecision'] | null;
  changedFiles?: number;
  reviews?: { nodes: Array<{ author: RawLogin; body: string; state: string; submittedAt: string | null }> };
  files?: { nodes: Array<{ path: string }> };
  reviewThreads?: {
    nodes: Array<{
      isResolved: boolean;
      isOutdated: boolean;
      path: string | null;
      line: number | null;
      originalLine: number | null;
      comments: { nodes: RawDiscussionComment[] };
    }>;
  };
}

const commentOf = (c: RawDiscussionComment) => ({ author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt, url: c.url });

// One of them as getDiscussion returns it.
export function discussionOf(kind: 'issue' | 'pr', raw: RawItemDiscussion): Discussion {
  const all = raw.reviews?.nodes.map((r) => ({ author: r.author?.login ?? '', body: r.body, state: r.state, submittedAt: r.submittedAt ?? '' }));
  const threads = raw.reviewThreads?.nodes
    .filter((t) => t.comments.nodes.length > 0)
    .map((t) => ({
      path: t.path,
      line: t.line ?? t.originalLine,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      url: t.comments.nodes[0]!.url,
      comments: t.comments.nodes.map(commentOf),
    }));
  return {
    number: raw.number,
    title: raw.title,
    createdAt: raw.createdAt,
    url: raw.url,
    state: raw.state,
    ...(kind === 'issue' && raw.state === 'CLOSED' && raw.stateReason ? { stateReason: raw.stateReason } : {}),
    ...(kind === 'pr'
      ? { isDraft: raw.isDraft ?? false, mergeable: raw.mergeable ?? 'UNKNOWN', baseRefName: raw.baseRefName ?? '', headRefName: raw.headRefName ?? '' }
      : {}),
    ...(all
      ? { reviews: all.filter((r) => r.body.trim() || ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)), decisions: reviewerDecisions(all) }
      : {}),
    ...(kind === 'pr' ? { reviewDecision: raw.reviewDecision ?? '' } : {}),
    ...(threads ? { threads } : {}),
    ...(raw.files ? { files: raw.files.nodes.map((f) => f.path) } : {}),
    ...(kind === 'pr' && raw.changedFiles !== undefined ? { changedFiles: raw.changedFiles } : {}),
    body: raw.body ?? '',
    author: raw.author?.login ?? '',
    labels: raw.labels.nodes.map((l) => l.name),
    comments: raw.comments.nodes.map(commentOf),
  };
}

export async function getItemDiscussions(issueNumber: number | undefined, prNumber: number | undefined): Promise<{ issue?: Discussion; pr?: Discussion }> {
  if (issueNumber === undefined && prNumber === undefined) return {};
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  type Raw = { data: { repository: { issue?: RawItemDiscussion | null; pullRequest?: RawItemDiscussion | null } } };
  const raw = JSON.parse(
    await ghApi([
      'api',
      'graphql',
      '-f',
      `query=${ITEM_DISCUSSIONS_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `repo=${repo}`,
      '-F',
      `issue=${issueNumber ?? 0}`,
      '-F',
      `pr=${prNumber ?? 0}`,
      '-F',
      `withIssue=${issueNumber !== undefined}`,
      '-F',
      `withPr=${prNumber !== undefined}`,
    ]),
  ) as Raw;
  const { issue, pullRequest } = raw.data.repository;
  return { ...(issue ? { issue: discussionOf('issue', issue) } : {}), ...(pullRequest ? { pr: discussionOf('pr', pullRequest) } : {}) };
}
