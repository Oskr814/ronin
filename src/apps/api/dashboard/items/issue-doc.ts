import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ExternalWork, WorkComment } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { issueByNumber, trackerNumbered, type NumberedIssues } from '@platform/integrations/registry/numbered-issues.js';
import { assigneeOf } from './tracker-changes.js';
import type { Discussion } from './types.js';

// An issue of the repo by its number, by the issues contract (#970): its
// half of an item's page, what a number is, and the number of a work. The
// issues people call by a number are numbered-issues.ts's. A GitHub issue of
// a workspace on Linear or JIRA is still shown when someone opens its URL
// (issueByNumber), and nothing is written on it (#1294).

// How many comments the page shows: the last ones.
const MAX_COMMENTS = 50;

// The number people call a work by, where the tracker numbers them by repo:
// the one whose ref workRef gives back. Null for a work of another scheme
// (ENG-12) or of another repo.
export function workNumber(numbered: Pick<NumberedIssues, 'ref'>, work: Pick<ExternalWork, 'ref' | 'key'>): number | null {
  const n = /(\d+)$/.exec(work.key)?.[1];

  return n !== undefined && sameRef(numbered.ref(Number(n)), work.ref) ? Number(n) : null;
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
    stateName: work.stateName,
    assignee: assigneeOf(work),
    ...(closed && work.closedReason ? { stateReason: work.closedReason === 'not_planned' ? 'NOT_PLANNED' : 'COMPLETED' } : {}),
    comments: comments.map((c) => ({ author: c.author ?? '', body: c.body, createdAt: c.createdAt.toISOString(), url: c.ref.url ?? work.url })),
  };
}

const notFound = (error: unknown) => error instanceof IntegrationError && error.code === 'not_found';

// Where an issue of the repo is read from by its number; null where it has none.
async function numberedOf(repo: string): Promise<NumberedIssues | null> {
  try {
    return await issueByNumber(repo);
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

// The issue's half of the page, its work and its last comments at once.
// Null where the repo has no issues by number.
export async function readIssueDoc(repo: string, number: number): Promise<Discussion | null> {
  const numbered = await numberedOf(repo);
  if (!numbered) return null;

  const ref = numbered.ref(number);
  const [work, comments] = await Promise.all([numbered.issues.get(ref), numbered.issues.comments(ref, { last: MAX_COMMENTS })]);

  return { ...issueDocOf(number, work, comments), ...(numbered.outsideTracker ? { readOnly: true as const } : {}) };
}

// What `number` is in the repo, for opening by its number something the
// dashboard doesn't list: a change of the code integration, or a work of
// the workspace's tracker by number (whose get says not_found for a
// change's number, where they share the numbers). With Linear or JIRA, only
// a change: their issues go by their key, not GitHub's (#1294). Null when
// it's neither.
export async function itemKindOf(repo: string, number: number): Promise<'issue' | 'pr' | null> {
  const code = await codeOf(repo);
  try {
    await code.code.getChange(code.change(number));
    return 'pr';
  } catch (error) {
    if (!notFound(error)) throw error;
  }

  const numbered = await trackerNumbered(repo);
  if (!numbered) return null;

  try {
    await numbered.issues.get(numbered.ref(number));
    return 'issue';
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}
