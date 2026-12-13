import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import type { ChangeComment } from '@platform/integrations/contract/code-review.js';
import { signature, withSignature } from '@platform/integrations/contract/signature.js';
import { codeOf, personIdentity, type RepoCode } from '@platform/integrations/registry/code-of.js';
import type { ChangeFilter } from '@platform/integrations/contract/code-content.js';
import { isBot } from './comments.js';
import type { ExplorationChange, FichaComment, PrComment } from './types.js';

// The exploration PR in the repo's code integration (#970): what the tick
// reads of it (its state, the comments on its findings and its
// conversation), what ronin writes on it (its body, ready, the merge, all
// with the connection's account) and what a person writes from the
// dashboard (a comment, an approval, as them).
//
// The rest of the domain keeps talking of the PR by its number, and of its
// comments by the number the processed comments and the replies key on.

// The number people call it by, the end of its key (owner/repo#12, !12).
export function numberOfKey(key: string): number {
  const match = /(\d+)$/.exec(key);
  if (!match) throw new Error(`no se entiende el número del cambio ${key}`);

  return Number(match[1]);
}

// A comment's number, the end of its ref's id: what the processed comments
// and the replies still key on.
function commentNumber(comment: ChangeComment): number {
  return numberOfKey(comment.ref.id);
}

export function explorationChangeOf(change: ExternalChange): ExplorationChange {
  return {
    number: numberOfKey(change.key),
    branch: change.branch,
    draft: change.draft,
    approved: change.reviewDecision === 'approved',
    body: change.body,
  };
}

function productCode(): Promise<RepoCode> {
  return codeOf(activeRepo().productRepo);
}

// The open changes of the product repo, by branch or by its start.
export async function openExplorationChanges(filter: Pick<ChangeFilter, 'branch' | 'branchPrefix'>): Promise<ExplorationChange[]> {
  const repo = await productCode();
  const changes = await repo.code.listChanges(repo.project, { ...filter, state: 'open' });

  return changes.map(explorationChangeOf);
}

// What ronin writes in a PR body, signed as it always was when its account
// is the dev's own (personal mode).
function signedBody(body: string): string {
  if (!install().ownAccount) return body;

  return withSignature(body, signature({ login: config.githubLogin, name: config.githubLogin }));
}

// Opened with the connection's account, ready for review; returns its number.
export async function openExplorationChange(input: { branch: string; base: string; title: string; body: string }): Promise<number> {
  const repo = await productCode();
  const ref = await repo.code.openChange({ project: repo.project, ...input, body: signedBody(input.body), draft: false });

  return numberOfKey((await repo.code.getChange(ref)).key);
}

// Its body, refreshed: nothing when it already says that.
export async function setExplorationBody(change: ExplorationChange, body: string): Promise<void> {
  const signed = signedBody(body);
  if (change.body === signed) return;

  const repo = await productCode();
  await repo.code.updateChange(repo.change(change.number), { body: signed });
}

export async function markExplorationReady(number: number): Promise<void> {
  const repo = await productCode();
  await repo.code.updateChange(repo.change(number), { draft: false });
}

// The comments on the PR's files: each thread's, the first one first, a
// reply pointing at it.
export async function fileComments(number: number): Promise<FichaComment[]> {
  const repo = await productCode();
  const { threads } = await repo.code.discussion(repo.change(number));
  const comments = threads.flatMap((t) => {
    const root = t.comments[0] ? commentNumber(t.comments[0]) : undefined;

    return t.comments.map((c, i): FichaComment => {
      const id = commentNumber(c);

      return {
        id,
        path: t.path,
        body: c.body,
        authorLogin: c.author?.login ?? '',
        reactionsEyes: c.reactions.eyes ?? 0,
        createdAt: c.createdAt.toISOString(),
        ...(i > 0 && root !== undefined ? { inReplyToId: root } : {}),
        ...(c.url ? { url: c.url } : {}),
      };
    });
  });

  return comments.sort((a, b) => a.createdAt!.localeCompare(b.createdAt!) || a.id - b.id);
}

// The PR's conversation, the oldest first.
export async function generalComments(number: number): Promise<PrComment[]> {
  const repo = await productCode();
  const { comments } = await repo.code.discussion(repo.change(number));

  return comments.map((c) => ({
    id: commentNumber(c),
    kind: 'issue',
    body: c.body,
    authorLogin: c.author?.login ?? '',
    reactionsEyes: c.reactions.eyes ?? 0,
    createdAt: c.createdAt.toISOString(),
  }));
}

// Who approved it, ronin left out: the findings' reviewers.
export async function approvers(number: number): Promise<string[]> {
  const repo = await productCode();
  const { reviews } = await repo.code.discussion(repo.change(number));
  const logins = reviews.flatMap((r) => (r.state === 'approved' && r.author?.login && !isBot(r.author.login) ? [r.author.login] : []));

  return [...new Set(logins)];
}

// Merged with the connection's account, only once approved: the gate
// mergePullRequest kept, asked again right before merging.
export async function mergeApproved(number: number): Promise<void> {
  const repo = await productCode();
  const ref = repo.change(number);
  const change = await repo.code.getChange(ref);
  if (change.reviewDecision !== 'approved') {
    throw new Error(`no se mergea el pull request #${number}: su revisión dice «${change.reviewDecision ?? 'sin regla'}», no aprobado`);
  }

  await repo.code.merge(ref, null);
}

// What a person wrote from the dashboard: where it is, to show it.
export interface Posted {
  url: string;
}

// The dashboard's person (session.login) in the repo's code integration.
async function asPerson(login: string, repoName: string) {
  const repo = await codeOf(repoName);

  return { repo, as: await personIdentity(login, repo) };
}

const posted = (url: string | undefined): Posted => ({ url: url ?? '' });

// A comment on a whole file of the PR, as the person.
export async function commentOnFileAs(login: string, repoName: string, number: number, path: string, body: string): Promise<Posted> {
  const { repo, as } = await asPerson(login, repoName);

  return posted((await repo.code.commentAs(repo.change(number), as, body, { path })).url);
}

// A comment in the PR's conversation, as the person.
export async function commentOnChangeAs(login: string, repoName: string, number: number, body: string): Promise<Posted> {
  const { repo, as } = await asPerson(login, repoName);

  return posted((await repo.code.commentAs(repo.change(number), as, body)).url);
}

// An approving review, as the person. One whose account is ronin's own
// can't approve: the integration says so.
export async function approveAs(login: string, repoName: string, number: number, body?: string): Promise<Posted> {
  const { repo, as } = await asPerson(login, repoName);
  const ref = await repo.code.review(repo.change(number), { verdict: 'approve', body: body ?? '' }, as);

  return posted(ref.url);
}
