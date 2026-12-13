import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ExternalWork, WorkComment } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { issuesOf, type RepoIssues } from '@platform/integrations/registry/issues-of.js';
import type { Discussion } from './types.js';

// An issue of the repo by its number, by the issues contract (#970): its
// half of an item's page, what a number is, and the number of a work. Only
// where the repo's tracker numbers its works by repo (workRef: GitHub
// Issues); where it doesn't, null, and the caller says what then.

// How many comments the page shows: the last ones.
const MAX_COMMENTS = 50;

// The number people call a work by, where the tracker numbers them by repo:
// the one whose ref workRef gives back. Null for a work of another scheme
// (ENG-12) or of another repo.
export function workNumber(tracker: Pick<RepoIssues, 'work'>, work: Pick<ExternalWork, 'ref' | 'key'>): number | null {
  const n = /(\d+)$/.exec(work.key)?.[1];
  if (n === undefined) return null;

  const ref = tracker.work(Number(n));

  return ref && sameRef(ref, work.ref) ? Number(n) : null;
}

const sameRef = (a: ExternalRef, b: ExternalRef) => a.connectionId === b.connectionId && a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();

export function issueDocOf(number: number, work: ExternalWork, comments: WorkComment[]): Discussion {
  const closed = work.status === 'closed';

  return {
    number,
    title: work.title,
    body: work.body,
    author: work.author?.login ?? '',
    createdAt: work.createdAt.toISOString(),
    url: work.url,
    state: closed ? 'CLOSED' : 'OPEN',
    ...(closed && work.closedReason ? { stateReason: work.closedReason === 'not_planned' ? 'NOT_PLANNED' : 'COMPLETED' } : {}),
    // ronin stops using labels (#970): the page doesn't show them.
    labels: [],
    comments: comments.map((c) => ({ author: c.author ?? '', body: c.body, createdAt: c.createdAt.toISOString(), url: c.ref.url ?? work.url })),
  };
}

// The issue's half of the page, its work and its last comments at once.
// Null where the tracker doesn't number its works by repo.
export async function readIssueDoc(repo: string, number: number): Promise<Discussion | null> {
  const tracker = await issuesOf(repo);
  const ref = tracker.work(number);
  if (!ref) return null;

  const [work, comments] = await Promise.all([tracker.issues.get(ref), tracker.issues.comments(ref, { last: MAX_COMMENTS })]);

  return issueDocOf(number, work, comments);
}

const notFound = (error: unknown) => error instanceof IntegrationError && error.code === 'not_found';

// What `number` is in the repo, for opening by its number something the
// dashboard doesn't list: a change of the code integration, or a work of
// the tracker (whose get says not_found for a change's number, where they
// share the numbers). Null when it's neither, or the tracker can't say.
export async function itemKindOf(repo: string, number: number): Promise<'issue' | 'pr' | null> {
  const code = await codeOf(repo);
  try {
    await code.code.getChange(code.change(number));
    return 'pr';
  } catch (error) {
    if (!notFound(error)) throw error;
  }

  const tracker = await issuesOf(repo);
  const ref = tracker.work(number);
  if (!ref) return null;

  try {
    await tracker.issues.get(ref);
    return 'issue';
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}
