import { createHash } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type { ExternalWork, IssuesIntegration, WorkComment } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { signedFor } from './repo-code.js';

// An issue of the active repo on GitHub, by its number, through the issues
// contract (#970, stage 2): the tracking issue of a spec, the issue a /spec
// or a /prototype came from. Its connection is the repo's tracker
// (issuesOf) when it numbers its works by repo (GitHub Issues, workRef);
// otherwise (a repo whose tracker is another) the GitHub connection of its
// code, which numbers its issues as before. Each write is ronin's, with the
// connection's own account.

export interface RepoIssue {
  issues: IssuesIntegration;
  ref: ExternalRef;
}

interface NumberedIssues {
  issues: IssuesIntegration;
  project: ProjectRef;
  ref(number: number): ExternalRef;
}

async function numberedIssues(repo: string): Promise<NumberedIssues> {
  const tracker = await issuesOf(repo);
  if (tracker.issues.workRef) {
    const workRef = tracker.issues.workRef.bind(tracker.issues);

    return { issues: tracker.issues, project: tracker.project, ref: (number) => workRef(tracker.project, number) };
  }

  const code = await codeOf(repo);
  const issues = code.integration === 'github' ? await connectionRegistry().resolve(code.connectionId, 'issues') : null;
  if (!issues?.workRef) throw new IntegrationError('not_found', `${repo} no tiene issues en GitHub`);

  const workRef = issues.workRef.bind(issues);

  return { issues, project: code.project, ref: (number) => workRef(code.project, number) };
}

export async function repoIssue(number: number): Promise<RepoIssue> {
  const numbered = await numberedIssues(activeRepo().productRepo);

  return { issues: numbered.issues, ref: numbered.ref(number) };
}

export async function readRepoIssue(number: number): Promise<ExternalWork> {
  const { issues, ref } = await repoIssue(number);

  return issues.get(ref);
}

export async function setRepoIssueBody(number: number, body: string): Promise<void> {
  const { issues, ref } = await repoIssue(number);

  await issues.updateBody(ref, body);
}

// Its comments, the oldest first: the last `last`, or all of them.
export async function repoIssueComments(number: number, last?: number): Promise<WorkComment[]> {
  const { issues, ref } = await repoIssue(number);

  return issues.comments(ref, last !== undefined ? { last } : {});
}

// A comment of ronin's: the same text on the same issue is written once.
export async function commentOnRepoIssue(number: number, body: string, what = 'comment'): Promise<void> {
  const { issues, ref } = await repoIssue(number);
  const key = `${what}:${ref.id}:${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;

  await issues.comment(ref, signedFor(issues, body), key);
}

// An issue ronin opens in the repo, once per key: opening it again returns
// the one there is. Its URL.
export async function openRepoIssue(input: { title: string; body: string }, key: string): Promise<{ url: string }> {
  const { issues, project } = await numberedIssues(activeRepo().productRepo);
  const work = await issues.create({ title: input.title, body: signedFor(issues, input.body), project }, key);

  return { url: work.url };
}
