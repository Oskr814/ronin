import { createHash } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ExternalWork, IssuesIntegration, WorkComment } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { signedFor } from './repo-code.js';

// An issue of the active repo on GitHub, by its number, through the issues
// contract (#970, stage 2): the tracking issue of a spec, the issue a /spec
// or a /prototype came from. Its connection is the repo's tracker when it's
// GitHub Issues; otherwise (a repo whose tracker is another, or none yet)
// the GitHub connection of its code, which numbers its issues as before.
// Each write is ronin's, with the connection's own account.

export interface RepoIssue {
  issues: IssuesIntegration;
  ref: ExternalRef;
}

async function connectionOf(repo: string): Promise<string> {
  const tracker = await getDb()
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .select(['connections.id', 'connections.integration'])
    .where('projects.repo', '=', repo)
    .where('connections.disabled_at', 'is', null)
    .executeTakeFirst();
  if (tracker?.integration === 'github') return tracker.id;

  const code = await codeOf(repo);
  if (code.integration !== 'github') throw new IntegrationError('not_found', `${repo} no tiene issues en GitHub`);

  return code.connectionId;
}

export async function repoIssue(number: number): Promise<RepoIssue> {
  const repo = activeRepo().productRepo;
  const connectionId = await connectionOf(repo);

  return { issues: await connectionRegistry().resolve(connectionId, 'issues'), ref: { connectionId, kind: 'work', id: `${repo}#${number}` } };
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
  const repo = activeRepo().productRepo;
  const connectionId = await connectionOf(repo);
  const issues = await connectionRegistry().resolve(connectionId, 'issues');
  const work = await issues.create({ title: input.title, body: signedFor(issues, input.body), project: { repo } }, key);

  return { url: work.url };
}
