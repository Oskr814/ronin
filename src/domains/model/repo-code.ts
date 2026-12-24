import { createHash } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { FailedCheck } from '@platform/agents/failure-signature.js';
import { config } from '@platform/config/config.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { PullRequestStatus } from './types.js';
import { sameIdentity, type Actor, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { ChangeStatus, ExternalChange } from '@platform/integrations/contract/code.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { signedAs } from '@platform/integrations/contract/signature.js';
import { codeOf, type RepoCode } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import type { BlockCheck, OwnApproval } from '@platform/state/local-state.js';
import { isRoninBranch } from '@platform/git/ronin-branch.js';
import { webUrl } from '@ui/web-url.js';
import { openChangeNumbers } from './open-changes.js';

// What the tick and the work's flows read and write of the active repo's
// pull requests, through its code integration (#970, stage 2): the same
// GitHub as before, by the contract. Each
// write here is ronin's, with the connection's own account.

// The most open pull requests a listing brings, as `gh pr list --limit` did.
const LIST_LIMIT = 300;

// GitHub cuts a status's description at this length.
const STATUS_DESCRIPTION_MAX = 140;

// What its CI says of its code, without ronin's own statuses (ronin/review,
// ronin/fix-comments…), which report ronin's work on it. With none at all,
// it hasn't started: pending, unless the repo runs no CI (`runsCi` false),
// where none will come.
export function checksOfChange(change: Pick<ExternalChange, 'checks'>, runsCi = true): Pick<PullRequestStatus, 'checksPassing' | 'checksPending'> {
  const ci = change.checks.filter((c) => !c.name.startsWith('ronin/'));
  if (ci.length === 0) return runsCi ? { checksPassing: false, checksPending: true } : { checksPassing: true, checksPending: false };

  return {
    checksPassing: ci.every((c) => c.state === 'success' || c.state === 'skipped'),
    checksPending: ci.some((c) => c.state === 'pending'),
  };
}

const STATES = { open: 'OPEN', closed: 'CLOSED', merged: 'MERGED' } as const;
const DECISIONS = { approved: 'APPROVED', changes_requested: 'CHANGES_REQUESTED', review_required: 'REVIEW_REQUIRED' } as const;

// The change as the tick has always read a pull request.
export function statusOfChange(change: ExternalChange, runsCi = true): PullRequestStatus {
  return {
    number: change.number,
    state: STATES[change.state],
    reviewDecision: change.reviewDecision ? DECISIONS[change.reviewDecision] : '',
    ...checksOfChange(change, runsCi),
    mergeable: change.mergeable === true,
    headRefName: change.branch,
    headRefOid: change.headSha,
    baseRefName: change.base,
    isDraft: change.draft,
    body: change.body,
    title: change.title,
    author: change.author?.login ?? null,
  };
}

// Whether the repo runs CI is only asked when a change has no checks of
// its own: one that reports them does, and costs nothing more.
async function statusesOf(repo: RepoCode, changes: ExternalChange[]): Promise<PullRequestStatus[]> {
  const bare = changes.some((c) => c.checks.every((check) => check.name.startsWith('ronin/')));
  const ci = bare && repo.code.runsCi ? await repo.code.runsCi(repo.project) : true;

  return changes.map((c) => statusOfChange(c, ci));
}

export async function activeCode(): Promise<RepoCode> {
  return codeOf(activeRepo().productRepo);
}

export async function readPrStatus(number: number): Promise<PullRequestStatus> {
  const repo = await activeCode();

  return (await statusesOf(repo, [await repo.code.getChange(repo.change(number))]))[0]!;
}

// ronin's open pull requests: the changes the model has open, read from the
// code integration by number, of ronin's branches (ronin/…, also under the
// name the repository's rules gave them, #991). Not a listing of every open
// pull request of the repository: with thousands open, that took most of
// the tick. One the model still has open that merged or closed meanwhile
// comes out, and its flow moves it in the model (syncMergedSlices).
export async function openRoninPrs(): Promise<PullRequestStatus[]> {
  const repo = await activeCode();
  const numbers = await openChangeNumbers(repo.project.repo);
  if (numbers.length === 0) return [];

  const changes = await readChanges(repo, numbers);
  const open = changes.filter((c) => c.state === 'open' && isRoninBranch(c.branch));

  return statusesOf(repo, open);
}

// The changes with those numbers, in one read; if one isn't there anymore
// (a transferred repository), the others one by one, without it.
async function readChanges(repo: RepoCode, numbers: number[]): Promise<ExternalChange[]> {
  try {
    return await repo.code.getChanges(numbers.map((n) => repo.change(n)));
  } catch (error) {
    if (!isIntegrationError(error, 'not_found')) throw error;
  }

  const read = await Promise.all(
    numbers.map((n) =>
      repo.code.getChange(repo.change(n)).catch((error: unknown) => {
        if (!isIntegrationError(error, 'not_found')) throw error;
        log.info(`pull request #${n}: el modelo lo tiene abierto y ya no está en ${repo.project.repo}`);
        return null;
      }),
    ),
  );

  return read.filter((c): c is ExternalChange => c !== null);
}

// Every open pull request, whoever opened it, and whether it conflicts
// with its base: what auto-merge decides on.
export async function openPrs(): Promise<Array<{ status: PullRequestStatus; conflicting: boolean }>> {
  const repo = await activeCode();
  const listed = await repo.code.listChanges(repo.project, { state: 'open', first: LIST_LIMIT });
  const statuses = await statusesOf(repo, listed);

  return listed.map((c, i) => ({ status: statuses[i]!, conflicting: c.mergeable === false }));
}

// What the conflicts worker needs of a pull request.
export interface PrHead {
  state: PullRequestStatus['state'];
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  title: string;
  body: string;
}

export async function readPrHead(number: number): Promise<PrHead> {
  const repo = await activeCode();
  const change = await repo.code.getChange(repo.change(number));

  return {
    state: STATES[change.state],
    headRefOid: change.headSha,
    headRefName: change.branch,
    baseRefName: change.base,
    isCrossRepository: change.fromFork,
    title: change.title,
    body: change.body,
  };
}

// The open pull requests stacked on a branch: a rebase of it would leave
// them on commits it no longer has.
export async function prsStackedOn(branch: string): Promise<number[]> {
  const repo = await activeCode();
  const listed = await repo.code.listChanges(repo.project, { state: 'open', base: branch, first: LIST_LIMIT });

  return listed.map((c) => c.number);
}

// What ronin writes with an account that is also a person's (personal
// mode, #503) carries its signature, as what the outbox sends. Without an
// identity of its own, the account is the configured login.
export function signedFor(integration: { actor: Actor }, body: string): string {
  const own = integration.actor.identity ? null : { login: config.githubLogin, name: config.githubLogin };

  return signedAs(integration.actor, body, own);
}

// The key of a comment of ronin's: the same text on the same pull request
// is written once. `again`: one that can be said again later (the same
// reason twice), once per moment.
export function commentKey(what: string, number: number, body: string, again = false): string {
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 16);

  return `${what}:${activeRepo().productRepo}#${number}:${hash}${again ? `:${Date.now()}` : ''}`;
}

export async function commentOnPr(number: number, body: string, what = 'comment', opts: { again?: boolean } = {}): Promise<void> {
  const repo = await activeCode();

  await repo.code.comment(repo.change(number), signedFor(repo.code, body), commentKey(what, number, body, opts.again));
}

export async function setPrBody(number: number, body: string): Promise<void> {
  const repo = await activeCode();

  await repo.code.updateChange(repo.change(number), { body: signedFor(repo.code, body) });
}

// Closed without merging; one already closed stays so.
export async function closePr(number: number): Promise<void> {
  const repo = await activeCode();

  await repo.code.closeChange(repo.change(number), null);
}

export type RoninStatusState = ChangeStatus['state'];

// ronin's own status on the head (ronin/review by default): what it's doing
// on the pull request. It only goes to the log when it can't be set.
export async function setRoninStatus(
  number: number,
  state: RoninStatusState,
  description: string,
  opts: { sha?: string; context?: string } = {},
): Promise<void> {
  const name = opts.context ?? 'ronin/review';
  try {
    const repo = await activeCode();
    await repo.code.setStatus(repo.change(number), {
      name,
      state,
      description: description.slice(0, STATUS_DESCRIPTION_MAX),
      ...(opts.sha ? { commitSha: opts.sha } : {}),
    });
  } catch (error) {
    log.error(`pull request #${number}: no se pudo poner el estado ${name} (${state})`, error);
  }
}

// The paths a pull request touches, and whether each one is new.
export async function prFileStatuses(number: number): Promise<Array<{ path: string; added: boolean }>> {
  const repo = await activeCode();

  return (await repo.code.changeFiles(repo.change(number))).files.map((f) => ({ path: f.path, added: f.status === 'added' }));
}

// The failed checks of its head with their logs, when the repo's host runs
// the CI; without it, none to read.
export async function failedChecksOf(number: number): Promise<FailedCheck[]> {
  const repo = await activeCode();
  if (!repo.code.ci) return [];

  const failed = await repo.code.ci.failedChecks(repo.change(number), { skip: (name) => name.startsWith('ronin/') });

  return failed.map((c) => ({ name: c.name, log: c.log }));
}

// The failed checks of its head by name, each with its link: what a block
// says. Only a web address is one: whoever publishes the check writes it.
export async function failingChecksOf(number: number): Promise<BlockCheck[]> {
  const repo = await activeCode();
  const { checks } = await repo.code.getChange(repo.change(number));

  return checks.filter((c) => c.state === 'failure' && !c.name.startsWith('ronin/')).map((c) => ({ name: c.name, ...(webUrl(c.url) ? { url: c.url } : {}) }));
}

// The pull requests stacked on a branch that just merged go to its base.
// GitHub doesn't move them when the branch goes: it closes them. A write
// that fails but left the base right anyway (seen live) counts as done.
export async function retargetDependents(mergedBranch: string, newBase: string): Promise<void> {
  const repo = await activeCode();

  for (const dependent of await repo.code.listChanges(repo.project, { state: 'open', base: mergedBranch, first: LIST_LIMIT })) {
    try {
      await repo.code.updateChange(dependent.ref, { base: newBase });
    } catch (error) {
      const now = await repo.code.getChange(dependent.ref);
      if (now.base !== newBase) throw error;
    }
  }
}

// The gate is here, not only in the docs: nothing merges without a person's
// approval, on the host or given in ronin (#658: one's own pull request in
// personal mode, which GitHub doesn't let its author approve) on the head
// it is on now. That one skips the base's rules when the repo asks for it
// (mergeAsAdmin), for a rule that wants an approval on the host. Merged with
// the connection's own account, on the head the gate looked at; then what
// was stacked on it goes to its base.
//
// `as`: the person who asked for this merge (#1081): it goes with their
// account, on the head they saw (`sha`), and where the base has no rule
// about reviews, the approvals themselves count. Only the one that skips the
// rules stays with the connection's: it's what the repo let ronin do.
export async function mergeApprovedPr(number: number, approved: { here?: OwnApproval; admin?: boolean; as?: IdentityRef; sha?: string } = {}): Promise<void> {
  const repo = await activeCode();
  const ref = repo.change(number);
  const change = await repo.code.getChange(ref);
  const decision = change.reviewDecision ?? (approved.as ? await decisionWithoutRule(number) : null);
  const here = decision !== 'changes_requested' && approved.here?.sha === change.headSha;
  if (decision !== 'approved' && !here) {
    throw new Error(`no se mergea el pull request #${number}: su revisión dice "${decision ?? ''}", no está aprobado`);
  }

  const overrideRules = here && decision !== 'approved' && approved.admin === true;
  const as = overrideRules ? null : (approved.as ?? null);
  await repo.code.merge(ref, as, { expectedHeadSha: approved.sha ?? change.headSha, ...(overrideRules ? { overrideRules } : {}) });
  await retargetDependents(change.branch, change.base);
}

// What the reviews say where the base has no rule about them, and the host
// decides nothing: each person's latest verdict, a comment leaving it
// standing and a dismissal taking it away. null without any.
export async function decisionWithoutRule(number: number): Promise<'approved' | 'changes_requested' | null> {
  const repo = await activeCode();
  const { reviews } = await repo.code.discussion(repo.change(number));
  const latest = new Map<string, string>();
  for (const review of [...reviews].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (review.author && review.state !== 'commented') latest.set(review.author.id, review.state);
  }

  const standing = [...latest.values()];
  if (standing.includes('changes_requested')) return 'changes_requested';

  return standing.includes('approved') ? 'approved' : null;
}

// Whether the account is the connection's own: ronin's. Without an identity
// of its own, the configured login.
function isRonin(code: { actor: Actor }, who: IdentityRef | null): boolean {
  if (!who) return false;

  const own = code.actor.identity;
  if (own) return sameIdentity(who, own);

  return sameLogin(who.login, config.githubLogin);
}

// An open thread on the diff, as the agent's actions name it: by its ref's
// id (thread:<id> on GitHub, as the review hands them since #970) and, on
// GitHub, by the REST id of its first comment.
export interface OpenDiffThread {
  id: string;
  commentId?: number;
  body: string;
  url?: string;
}

// The unresolved threads someone other than ronin opened: what
// fix-comments asks ronin to fix. A thread a person resolved is how they leave it out.
export async function othersOpenThreads(number: number): Promise<OpenDiffThread[]> {
  const repo = await activeCode();
  const { threads } = await repo.code.discussion(repo.change(number));

  return threads
    .filter((t) => !t.resolved && !isRonin(repo.code, t.comments[0]?.author ?? null))
    .map((t) => {
      const first = t.comments[0];
      const restId = first ? Number(first.ref.id.slice(first.ref.id.lastIndexOf(':') + 1)) : NaN;

      return { id: t.ref.id, ...(Number.isSafeInteger(restId) && restId > 0 ? { commentId: restId } : {}), body: first?.body ?? '', url: first?.url ?? t.url };
    });
}
