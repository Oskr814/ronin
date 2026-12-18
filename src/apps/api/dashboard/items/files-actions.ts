import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { sameIdentity, type ExternalRef, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { DiffSpot, PendingReview, ReviewVerdict } from '@platform/integrations/contract/code-review.js';
import { codeOf, personIdentity, type RepoCode } from '@platform/integrations/registry/code-of.js';
import { DomainError } from '@platform/errors.js';
import { askRonin, fixCommentsRequest } from './decision.js';
import { autoMergeDirect } from './actions.js';
import { sideFrom, type PrFiles } from './files-view.js';
import type { Command } from '@platform/commands/store.js';
import type { Wake } from './types.js';

// What can be done on a PR's files from the dashboard (#111), as whoever is
// logged in, through the repo's code integration (#970) with the account
// they connected (personIdentity): comment a line, a range or the whole
// file, reply in a thread, resolve or reopen it, mark a file as viewed, and
// the review: the person's pending one, then Comment, Approve or Request
// changes. A comment reaches ronin as one written on the host does: its
// webhook.
//
// What only some integrations have goes by their capabilities: without a
// pending review, what would go into it goes out at once, and a review is
// sent whole; without viewed files, marking one is refused.
//
// Everything is checked against the PR as last read (items/files.ts): a
// file it changes, a thread or comment it has. The integration decides the
// rest (a line outside the diff, who may comment).

export class FilesActionError extends DomainError {}

// GitHub's own limit on a comment's body.
const MAX_TEXT = 65_536;

function text(body: Record<string, unknown>): string {
  const value = typeof body.text === 'string' ? body.text.trim() : '';
  if (!value) throw new FilesActionError('falta el comentario');
  if (value.length > MAX_TEXT) throw new FilesActionError('el comentario es demasiado largo');
  return value;
}

// A commit's id: git's 40 hex characters (64 with SHA-256), or a host's
// own; the integration checks it's one of the PR's.
const COMMIT = /^[0-9A-Za-z]{7,64}$/;
const commitOf = (value: unknown) => (typeof value === 'string' && COMMIT.test(value) ? value : '');

const lineNumber = (value: unknown) => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : undefined);

function spotOf(body: Record<string, unknown>, files: PrFiles): DiffSpot {
  const path = typeof body.path === 'string' ? body.path : '';
  if (!files.files.some((f) => f.path === path)) throw new FilesActionError('el pull request no cambia ese archivo');
  const commitSha = commitOf(body.commitId);
  if (!commitSha) throw new FilesActionError('falta el commit del diff');
  if (body.subject === 'file') return { path, commitSha };
  const side = body.side === 'LEFT' || body.side === 'RIGHT' ? body.side : undefined;
  const line = lineNumber(body.line);
  const startLine = body.startLine === undefined ? undefined : lineNumber(body.startLine);
  if (!side || !line || (body.startLine !== undefined && (!startLine || startLine > line))) throw new FilesActionError('esa línea no es del diff');
  return { path, commitSha, lines: { side: sideFrom(side), line, ...(startLine !== undefined ? { startLine } : {}) } };
}

// The dashboard's names for a review's verdict.
const VERDICTS = new Map<unknown, ReviewVerdict>([
  ['COMMENT', 'comment'],
  ['APPROVE', 'approve'],
  ['REQUEST_CHANGES', 'request_changes'],
]);

// A pending comment of the person's review, by the id the page has.
function pendingComment(pending: PendingReview | null, id: unknown): ExternalRef {
  const found = pending?.threads.flatMap((t) => t.comments).find((c) => c.ref.id === id);
  if (!found) throw new FilesActionError('ese comentario no está en tu revisión');
  return found.ref;
}

const posted = (ref: ExternalRef) => ({ id: ref.id, url: ref.url ?? '' });

// Whether ronin opened the PR: the connection's own account, or, when the
// integration doesn't say which that is, ronin's login.
function ronins(repo: RepoCode, files: PrFiles, botLogin: string): boolean {
  const own = repo.code.actor.identity;
  if (own) return sameIdentity(files.authorRef ?? null, own);

  return files.author.toLowerCase() === botLogin.toLowerCase();
}

// `review`: the comment or reply goes into the person's pending review
// instead of out at once. `botLogin`: ronin's, whose PRs can ask it to take
// the review's comments (#446, as commands since #831). `known`: the
// person's pending review as the dashboard keeps it (#504); without it,
// what needs it reads it first.
export async function runFilesAction(
  entry: RepoEntry,
  prNumber: number,
  files: PrFiles,
  session: Session,
  body: Record<string, unknown>,
  botLogin: string,
  known?: PendingReview | null,
  wake: Wake = async () => {},
): Promise<{ id: string; url: string } | { ok: true } | { url: string; fix?: Command; autoMerge?: Command }> {
  const repo = await codeOf(entry.productRepo);
  const { code } = repo;
  const ref = repo.change(prNumber);
  const pendings = code.pendingReviews;
  const person = (): Promise<IdentityRef> => personIdentity(session.login, repo);
  const readPending = async (as: IdentityRef) => (pendings ? pendings.pendingReview(ref, as) : null);

  // With the one kept; if the integration says no, it's read again and,
  // if it's another one by now (sent, discarded or started elsewhere),
  // `use` runs once more with it. Each `use` writes only as its last step.
  const withPending = async <T>(as: IdentityRef, use: (pending: PendingReview | null) => Promise<T>): Promise<T> => {
    if (known === undefined) return use(await readPending(as));

    try {
      return await use(known);
    } catch (error) {
      const now = await readPending(as);
      if ((now?.ref.id ?? null) === (known?.ref.id ?? null)) throw error;

      return use(now);
    }
  };

  switch (body.action) {
    case 'comment': {
      const spot = spotOf(body, files);
      const said = text(body);
      const as = await person();
      if (body.review !== true || !pendings) return posted(await code.commentAs(ref, as, said, spot));

      await pendings.addPendingComment(ref, as, spot, said);

      return { ok: true };
    }
    case 'reply': {
      const thread = files.threads.find((t) => t.comments.some((c) => c.id === body.commentId));
      if (!thread) throw new FilesActionError('ese comentario no es de este pull request');
      const said = text(body);
      const as = await person();
      if (body.review !== true || !pendings) return posted(await code.reply(ref, thread.ref, said, as));

      await pendings.addPendingReply(ref, thread.ref, as, said);

      return { ok: true };
    }
    // A general comment, the person's own: what answers one, or a review's text, from the chat (#1080).
    case 'general':
      return posted(await code.commentAs(ref, await person(), text(body)));
    case 'resolve': {
      const thread = files.threads.find((t) => t.id === body.threadId);
      if (!thread) throw new FilesActionError('esa conversación no es de este pull request');

      await code.resolveThread(ref, thread.ref, body.resolved !== false, await person());

      return { ok: true };
    }
    case 'viewed': {
      if (!files.files.some((f) => f.path === body.path)) throw new FilesActionError('el pull request no cambia ese archivo');
      if (!code.viewed) throw new FilesActionError('aquí no se marcan los archivos como vistos');

      await code.viewed.setFileViewed(ref, await person(), body.path as string, body.viewed !== false);

      return { ok: true };
    }
    case 'pending-edit': {
      const said = text(body);
      const as = await person();

      return withPending(as, async (pending) => {
        await pendings!.editPendingComment(ref, pendingComment(pending, body.commentId), as, said);

        return { ok: true as const };
      });
    }
    case 'pending-delete': {
      const as = await person();

      return withPending(as, async (pending) => {
        await pendings!.deletePendingComment(ref, pendingComment(pending, body.commentId), as);

        return { ok: true as const };
      });
    }
    case 'discard': {
      const as = await person();

      return withPending(as, async (pending) => {
        if (!pending) throw new FilesActionError('no tienes una revisión empezada en este pull request');
        await pendings!.discardPendingReview(ref, as);

        return { ok: true as const };
      });
    }
    case 'submit': {
      const verdict = VERDICTS.get(body.event);
      if (!verdict) throw new FilesActionError('falta si comentas, apruebas o pides cambios');
      const as = await person();
      // The integration's rule, said before asking it.
      if (verdict !== 'comment' && sameIdentity(files.authorRef ?? null, as))
        throw new FilesActionError('no puedes aprobar ni pedir cambios en tu propio pull request');
      const summary = typeof body.text === 'string' ? body.text.trim() : '';
      if (summary.length > MAX_TEXT) throw new FilesActionError('el resumen es demasiado largo');
      const commitSha = commitOf(body.commitId) || files.headSha;
      const sentRef = await withPending(as, async (pending) => {
        if (verdict === 'comment' && !pending && !summary) throw new FilesActionError('no hay nada para mandar: comenta algo o escribe un resumen');
        if (pending && pendings) return pendings.submitPendingReview(ref, as, verdict, summary);

        return code.review(ref, { verdict, body: summary, commitSha }, as);
      });
      const sent = { url: sentRef.url ?? '' };
      // ronin doesn't read a review's summary, only its comments, and only
      // acts on them when asked: the ask goes to ronin, after (#446).
      if (body.fixComments === true && ronins(repo, files, botLogin)) {
        const { command } = await askRonin(
          entry.productRepo,
          { prNumber, pr: { author: files.author } },
          session.login,
          'adjust',
          fixCommentsRequest(''),
          wake,
          botLogin,
        );
        return { url: sent.url, fix: command };
      }
      // An approval can turn on the PR's auto-merge too, on any PR, and ronin
      // answers with what's still missing. Never along with the fix-comments:
      // it would merge before ronin got to them.
      if (body.autoMerge === true && verdict === 'approve')
        return { url: sent.url, autoMerge: await autoMergeDirect(entry, prNumber, session.login, true, wake) };

      return sent;
    }
    default:
      throw new FilesActionError('no existe esa acción');
  }
}
