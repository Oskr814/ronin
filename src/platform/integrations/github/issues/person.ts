import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ClosedReason, ExternalWork, NewWork, WorkEdit } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubClient } from '../client.js';
import { commentRef, keptMarker, type Repo, type RestComment, type RestIssue } from '../shared.js';

// What a person writes on GitHub Issues from the dashboard (#970): an issue,
// a comment, its text, closing one, with their own token (`as`), or the connection's
// with null. Where GithubIssues has no way to a person's token, with the
// connection's whoever `as` is (capabilities.personWrites).

// What these writes use of GithubIssues (issues.ts).
export interface GithubIssuesCore {
  readonly connectionId: string;
  clientOf(as: IdentityRef | null): Promise<GithubClient>;
  // One of the repos it writes to, or invalid.
  writableRepo(repo: string): Repo;
  parseRef(ref: ExternalRef): { repo: Repo; number: number };
  view(repo: Repo, issue: RestIssue): ExternalWork;
}

export async function createAs(core: GithubIssuesCore, work: NewWork, as: IdentityRef | null): Promise<ExternalWork> {
  const repo = core.writableRepo(work.project.repo);
  if (work.assignee && !work.assignee.login) throw new IntegrationError('invalid', `GitHub: para asignar hace falta el login de la cuenta ${work.assignee.id}`);

  const client = await core.clientOf(as);
  const { data } = await client.rest<RestIssue>('POST', `/repos/${repo.fullName}/issues`, {
    title: work.title,
    body: work.body,
    ...(work.assignee ? { assignees: [work.assignee.login] } : {}),
  });

  return core.view(repo, data);
}

export async function commentAs(core: GithubIssuesCore, ref: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const { data } = await client.rest<RestComment>('POST', `/repos/${repo.fullName}/issues/${number}/comments`, { body });

  return commentRef(core.connectionId, { id: String(data.id), url: data.html_url });
}

export async function editAs(core: GithubIssuesCore, ref: ExternalRef, edit: WorkEdit, as: IdentityRef | null): Promise<void> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const path = `/repos/${repo.fullName}/issues/${number}`;
  const { data: issue } = await client.rest<RestIssue>('GET', path);
  if (issue.pull_request) throw new IntegrationError('not_found', `GitHub: ${repo.fullName}#${number} es un pull request, no un issue`);

  const current = issue.body ?? '';
  const body = edit.body === undefined ? current : keptMarker(current, edit.body);
  const fields = {
    ...(edit.title !== undefined && edit.title !== issue.title ? { title: edit.title } : {}),
    ...(body !== current ? { body } : {}),
  };
  if (Object.keys(fields).length > 0) await client.rest('PATCH', path, fields);
}

// What GitHub's "Close as completed" and "Close as not planned" send.
export async function close(core: GithubIssuesCore, ref: ExternalRef, reason: ClosedReason, as: IdentityRef | null): Promise<boolean> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const path = `/repos/${repo.fullName}/issues/${number}`;
  const { data: issue } = await client.rest<RestIssue>('GET', path);
  if (issue.pull_request) throw new IntegrationError('not_found', `GitHub: ${repo.fullName}#${number} es un pull request, no un issue`);
  if (issue.state === 'closed') return false;

  await client.rest('PATCH', path, { state: 'closed', state_reason: reason });

  return true;
}
