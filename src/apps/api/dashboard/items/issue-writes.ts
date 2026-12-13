import type { IdentityRef } from '@platform/integrations/contract/common.js';
import type { ClosedReason } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { issuesOf, type RepoIssues } from '@platform/integrations/registry/issues-of.js';
import { workNumber } from './issue-doc.js';

// What a person writes on an issue of the repo from the dashboard, by the
// issues contract (#970): a comment, closing it, a new one. As the person
// (personIdentity, their account of Mis cuentas): where the tracker can't
// write as them (capabilities.personWrites), as the connection. Without an
// account connected, the person is asked to connect it, as for a PR.

async function writer(login: string, repo: string): Promise<{ tracker: RepoIssues; as: IdentityRef }> {
  const [tracker, as] = await Promise.all([issuesOf(repo), codeOf(repo).then((code) => personIdentity(login, code))]);

  return { tracker, as };
}

function workOf(tracker: RepoIssues, number: number) {
  const ref = tracker.work(number);
  if (!ref)
    throw new IntegrationError('invalid', `El tracker de ${tracker.project.repo} no numera sus issues así: #${number} no se puede escribir desde aquí.`);

  return ref;
}

export async function commentOnIssueAs(login: string, repo: string, number: number, body: string): Promise<{ url: string }> {
  const { tracker, as } = await writer(login, repo);
  const comment = await tracker.issues.commentAs(workOf(tracker, number), body, as);

  return { url: comment.url ?? '' };
}

// Its URL, as the page links it. Already closed: nothing written.
export async function closeIssueAs(login: string, repo: string, number: number, reason: ClosedReason = 'not_planned'): Promise<{ url: string }> {
  const { tracker, as } = await writer(login, repo);
  const ref = workOf(tracker, number);
  const [, work] = await Promise.all([tracker.issues.close(ref, reason, as), tracker.issues.get(ref)]);

  return { url: work.url };
}

export async function createIssueAs(login: string, repo: string, issue: { title: string; body: string }): Promise<{ number: number; url: string }> {
  const { tracker, as } = await writer(login, repo);
  const work = await tracker.issues.createAs({ ...issue, project: tracker.project }, as);
  const number = workNumber(tracker, work);
  if (number === null) throw new IntegrationError('invalid', `El tracker de ${repo} no numera sus issues por repositorio: el issue quedó en ${work.url}.`);

  return { number, url: work.url };
}
