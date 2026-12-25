import type { IdentityRef } from '@platform/integrations/contract/common.js';
import type { ClosedReason, WorkEdit } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { numberedIssues, type NumberedIssues } from '@platform/integrations/registry/numbered-issues.js';
import { ActionError } from './actions/view.js';
import { refusedEdit } from './edit-text.js';
import { workNumber } from './issue-doc.js';

// What a person writes on an issue of the repo from the dashboard, by the
// issues contract (#970): a comment, its text, closing it, a new one. The issue is
// the one people call by its number (numbered-issues.ts), where the repo's
// tracker numbers them by repo: with Linear or JIRA nothing is written on
// GitHub's (#1294). As the person (personIdentity, their
// account of Mis cuentas): where the tracker can't write as them
// (capabilities.personWrites), as the connection. Without an account
// connected, the person is asked to connect it, as for a PR. A repo with
// no issues by number says not_found.

async function writer(login: string, repo: string): Promise<{ numbered: NumberedIssues; as: IdentityRef }> {
  const [numbered, as] = await Promise.all([numberedIssues(repo), codeOf(repo).then((code) => personIdentity(login, code))]);

  return { numbered, as };
}

export async function commentOnIssueAs(login: string, repo: string, number: number, body: string): Promise<{ url: string }> {
  const { numbered, as } = await writer(login, repo);
  const comment = await numbered.issues.commentAs(numbered.ref(number), body, as);

  return { url: comment.url ?? '' };
}

// Its title, its description or both (#1198).
export async function editIssueAs(login: string, repo: string, number: number, edit: WorkEdit): Promise<{ url: string }> {
  const { numbered, as } = await writer(login, repo);
  const { issues } = numbered;
  if (!issues.editAs) throw new IntegrationError('unsupported', `Los issues de ${repo} no se editan desde el tablero.`);

  const ref = numbered.ref(number);
  const { url, body } = await issues.get(ref);
  const refused = refusedEdit(body, edit);
  if (refused) throw new ActionError(refused);

  await issues.editAs(ref, edit, as);

  return { url };
}

// Its URL, as the page links it. Already closed: nothing written.
export async function closeIssueAs(login: string, repo: string, number: number, reason: ClosedReason = 'not_planned'): Promise<{ url: string }> {
  const { numbered, as } = await writer(login, repo);
  const ref = numbered.ref(number);
  const [, work] = await Promise.all([numbered.issues.close(ref, reason, as), numbered.issues.get(ref)]);

  return { url: work.url };
}

// An issue the same as `issue`, made by the person since `since`: what a
// retry looks for before creating, since createAs takes no key and a
// failure may come after the issue was made (#959). The last changed first,
// as the tracker lists them; null if there's none.
export async function findCreatedAs(
  login: string,
  repo: string,
  issue: { title: string; body: string },
  since: Date,
): Promise<{ number: number; url: string } | null> {
  const { numbered, as } = await writer(login, repo);
  const open = await numbered.issues.openWorks({ first: 30, project: numbered.project });
  const same = open.find(
    (work) =>
      work.title === issue.title &&
      work.body.trim() === issue.body.trim() &&
      work.createdAt.getTime() >= since.getTime() &&
      (!as || !work.author || work.author.id === as.id),
  );
  const number = same ? workNumber(numbered, same) : null;

  return same && number !== null ? { number, url: same.url } : null;
}

export async function createIssueAs(login: string, repo: string, issue: { title: string; body: string }): Promise<{ number: number; url: string }> {
  const { numbered, as } = await writer(login, repo);
  const work = await numbered.issues.createAs({ ...issue, project: numbered.project }, as);
  const number = workNumber(numbered, work);
  if (number === null) throw new IntegrationError('invalid', `El issue quedó en ${work.url}, pero sin un número de ${repo}.`);

  return { number, url: work.url };
}
