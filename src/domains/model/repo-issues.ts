import { createHash } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ExternalWork, IssuesIntegration, WorkComment } from '@platform/integrations/contract/issues.js';
import { issueByNumber, numberedIssues } from '@platform/integrations/registry/numbered-issues.js';
import { getDb } from '@platform/db/db.js';
import { signedFor } from './repo-code.js';
import { createTrackerWork, otherTracker } from './tracker-work.js';

// An issue of the active repo, by its number, through the issues contract
// (#970, stage 2): the tracking issue of a spec, the issue a /spec or a
// /prototype came from. Which connection numbers them is
// registry/numbered-issues.ts's: one is read wherever it is, and written
// only in the workspace's tracker (#1294). Each write is ronin's, with the
// connection's own account.

export interface RepoIssue {
  issues: IssuesIntegration;
  ref: ExternalRef;
}

export async function repoIssue(number: number): Promise<RepoIssue> {
  const numbered = await numberedIssues(activeRepo().productRepo);

  return { issues: numbered.issues, ref: numbered.ref(number) };
}

async function issueToRead(number: number): Promise<RepoIssue> {
  const numbered = await issueByNumber(activeRepo().productRepo);

  return { issues: numbered.issues, ref: numbered.ref(number) };
}

export async function readRepoIssue(number: number): Promise<ExternalWork> {
  const { issues, ref } = await issueToRead(number);

  return issues.get(ref);
}

export async function setRepoIssueBody(number: number, body: string): Promise<void> {
  const { issues, ref } = await repoIssue(number);

  await issues.updateBody(ref, body);
}

// Its comments, the oldest first: the last `last`, or all of them.
export async function repoIssueComments(number: number, last?: number): Promise<WorkComment[]> {
  const { issues, ref } = await issueToRead(number);

  return issues.comments(ref, last !== undefined ? { last } : {});
}

// A comment of ronin's: the same text on the same issue is written once.
export async function commentOnRepoIssue(number: number, body: string, what = 'comment'): Promise<void> {
  const { issues, ref } = await repoIssue(number);
  const key = `${what}:${ref.id}:${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;

  await issues.comment(ref, signedFor(issues, body), key);
}

// An issue ronin opens for the repo, in its workspace's tracker, once per
// key: opening it again returns the one there is. Its URL.
export async function openRepoIssue(input: { title: string; body: string }, key: string): Promise<{ url: string }> {
  const repo = activeRepo().productRepo;
  const tracker = await otherTracker(repo);
  if (tracker) {
    const { work } = await createTrackerWork(tracker.db, repo, { title: input.title, body: signedFor(tracker.issues, input.body) }, key, { by: null });

    return { url: work.url };
  }

  const { issues, project } = await numberedIssues(repo);
  const work = await issues.create({ title: input.title, body: signedFor(issues, input.body), project }, key);

  return { url: work.url };
}

// Of these issues of the active repo, the open ones ronin isn't carrying:
// what a /spike, an /explore or a /spec asked from the tablero can still
// take. ronin carries one whose work it was handed (ready, in progress or
// in review); before #970 that was the `ronin` label.
export async function openUnmanagedIssues(numbers: number[]): Promise<Set<number>> {
  if (numbers.length === 0) return new Set();

  const repo = activeRepo().productRepo;
  const carried = await getDb()
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'works.id').on('external_refs.entity_type', '=', 'work').on('external_refs.kind', '=', 'work'),
    )
    .select('external_refs.external_id')
    .where('projects.repo', '=', repo)
    .where('works.state', 'in', ['ready', 'in_progress', 'in_review'])
    .where(
      'external_refs.external_id',
      'in',
      numbers.map((n) => `${repo}#${n}`),
    )
    .execute();
  const taken = new Set(carried.map((r) => r.external_id));

  const open = new Set<number>();
  for (const number of numbers.filter((n) => !taken.has(`${repo}#${n}`))) {
    if ((await readRepoIssue(number)).status === 'open') open.add(number);
  }

  return open;
}
