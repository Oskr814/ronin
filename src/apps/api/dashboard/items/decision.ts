import { sameLogin } from '@platform/integrations/contract/login.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { sameIdentity, type ExternalRef, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { DiffSpot, ReviewVerdict } from '@platform/integrations/contract/code-review.js';
import { codeOf, personIdentity, type RepoCode } from '@platform/integrations/registry/code-of.js';
import type { Discussion, PrFiles, Wake } from './types.js';
import { DomainError } from '@platform/errors.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { createCommand, type Command } from '@platform/commands/store.js';
import { FIX_COMMENTS } from '@platform/commands/mentions.js';
import { recordOwnApproval } from '@platform/state/local-state.js';
import { autoMergeDirect } from './actions.js';
import { sweepOwnApproved } from '@domains/develop/auto-merge.js';
import { addMessage } from '@domains/spec/store-messages.js';
import { openSessionOf } from '@domains/spec/store.js';
import { wake as wakeSpec } from '@domains/spec/lifecycle.js';
import { conversationUrl } from '@domains/spec/milestones.js';

// What's decided about a PR ronin opened, from its page (#195), as whoever
// is logged in, through the code contract (#970): merge it, ask ronin for
// an adjustment, or close it. The approval and the closing are the person's
// on GitHub; what's asked of ronin goes straight to it (#446): a command,
// which the PR's run takes as one more mention (platform/commands/
// mentions.ts), and `wake` starts that run now instead of waiting for a
// webhook. Nothing is asked in a GitHub comment (#831); the answer is on the
// item's page. Line comments from Archivos are still a review on GitHub:
// those live on the code. An integration without a person's pending review
// (CodeCapabilities.pendingReview) has nothing pending: an approval is a
// review at once, and the notes, comments on the diff.
//
// A PR by anyone else keeps GitHub's own review (items/files-actions.ts).
//
// One's own PR, with ronin working as oneself (personal mode, where ronin
// opens the PRs with the person's own token): GitHub doesn't let its author
// approve it, so the approval stays in ronin, on the head looked at
// (#658), and auto-merge, the merge and a spec's start count it.

export class DecisionError extends DomainError {}

// `answer`: the answers to the questions its internal review left in the
// description (#194), a mention like an adjustment's, without the pending
// comments of Archivos.
// `adjust-line`: an adjustment asked from a line, a range or a file of
// Archivos (#491), straight to ronin with where it is, without the pending
// comments.
// `notes`: what was picked in Archivos and written about it, sent together:
// every one is a comment of the person's review on GitHub; the questions and
// the changes also go to ronin in one request, which answers each in its
// thread.
export type Decision = 'approve' | 'adjust' | 'adjust-line' | 'close' | 'answer' | 'notes';

export type NoteKind = 'comment' | 'change' | 'ask';
interface Note {
  kind: NoteKind;
  spot: { path: string; subject: 'line' | 'file'; side?: 'LEFT' | 'RIGHT'; line?: number };
  quote: string;
  text: string;
}
const NOTE_LABEL: Record<NoteKind, string> = { comment: '', change: 'Cambio para ronin', ask: 'Pregunta para ronin' };
const MAX_NOTES = 30;

// The notes as the dashboard sends them, checked: on a file of the PR, a
// line of its diff or the whole file, with something written.
export function notesOf(raw: unknown, files: PrFiles): Note[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new DecisionError('no hay comentarios para enviar');
  if (raw.length > MAX_NOTES) throw new DecisionError(`son demasiados comentarios juntos: hasta ${MAX_NOTES}`);

  return raw.map((n: Record<string, unknown>) => {
    const kind = n.kind;
    if (kind !== 'comment' && kind !== 'change' && kind !== 'ask') throw new DecisionError('un comentario no tiene un tipo válido');
    const text = typeof n.text === 'string' ? n.text.trim() : '';
    if (!text) throw new DecisionError('falta el texto de un comentario');
    if (text.length > 8_000) throw new DecisionError('un comentario es demasiado largo');
    const path = typeof n.path === 'string' ? n.path : '';
    if (!files.files.some((f) => f.path === path)) throw new DecisionError('el pull request no cambia ese archivo');
    const quote = typeof n.quote === 'string' ? n.quote.trim().slice(0, 300) : '';
    const line = Number.isInteger(n.line) && (n.line as number) > 0 ? (n.line as number) : 0;
    const spot: Note['spot'] = line ? { path, subject: 'line', side: n.side === 'LEFT' ? 'LEFT' : 'RIGHT', line } : { path, subject: 'file' };

    return { kind, spot, quote, text };
  });
}

// A note's comment on GitHub: what it quotes, what kind it is, and what was written.
export function noteBody(note: Note): string {
  const quote = note.quote
    ? `${note.quote
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}\n\n`
    : '';
  const label = NOTE_LABEL[note.kind];

  return `${quote}${label ? `**${label}:** ` : ''}${note.text}`;
}

// What ronin is asked: each question and change with the id of its
// comment, to answer it in its thread.
export function notesRequest(login: string, asked: Array<Note & { commentId: number }>): string {
  const items = asked.map((n, i) => {
    const where = n.spot.subject === 'line' ? `línea ${n.spot.line}` : 'el archivo';
    return `${i + 1}. ${n.kind === 'ask' ? 'Pregunta' : 'Cambio'} · \`${n.spot.path}\` · ${where} · comentario ${n.commentId}\n${n.text}`;
  });

  return [
    `${login} dejó en Archivos, en su review de GitHub, ${asked.length === 1 ? 'este pedido' : 'estos pedidos'} para ronin. Responde cada uno en su hilo, con pr.reply y el id de su comentario: una pregunta, con la respuesta, sin cambiar código si no hace falta; un cambio, hazlo y di en el hilo qué cambiaste.`,
    ...items,
  ].join('\n\n');
}

// GitHub's own limit on a comment's body.
const MAX_TEXT = 65_536;
const same = sameLogin;

// What a decision reads of the person's pending review: its comments, for a
// spec's conversation.
export interface KnownPending {
  threads: Array<{ path: string; subject: 'line' | 'file'; line: number | null; originalLine: number | null; comments: Array<{ body: string }> }>;
}

export interface DecisionTarget {
  prNumber: number;
  // The issue it closes, if it has one: closing the PR can close it too.
  issueNumber?: number;
  files: PrFiles;
  pr: Discussion;
  // The person's pending review as the dashboard keeps it (#504); without
  // it, it's read first.
  pending?: KnownPending | null;
}

// A note's place on the diff of the head the person looked at.
function spotOf(spot: Note['spot'], headSha: string): DiffSpot {
  const side = spot.side === 'LEFT' ? 'base' : 'head';

  return { path: spot.path, commitSha: headSha, ...(spot.subject === 'line' && spot.line ? { lines: { side, line: spot.line } } : {}) };
}

// The PR's issue closed along with it, as the person, by the issues
// contract (#970): its URL. Read before anything is written: a repo whose
// tracker doesn't number its works by repo can't close it by its number.
async function issueCloser(repo: string, number: number): Promise<(as: IdentityRef | null) => Promise<{ url: string }>> {
  const tracker = await issuesOf(repo);
  const ref = tracker.work(number);
  if (!ref) throw new DecisionError(`el issue #${number} no se puede cerrar desde aquí: el tracker de este repositorio no lo numera así`);

  return async (as) => {
    const [, work] = await Promise.all([tracker.issues.close(ref, 'not_planned', as), tracker.issues.get(ref)]);

    return { url: work.url };
  };
}

// Writing with the person's pending review (#504): the
// one kept, and if a write is refused before anything was written and the
// one there is now isn't the same (one sent or started elsewhere), once more
// with that one.
async function withKnown<T>(
  known: KnownPending | null | undefined,
  read: () => Promise<KnownPending | null>,
  use: (pending: KnownPending | null, wrote: <R>(write: Promise<R>) => Promise<R>) => Promise<T>,
): Promise<T> {
  let written = false;
  const wrote = async <R>(write: Promise<R>): Promise<R> => {
    const done = await write;
    written = true;
    return done;
  };
  if (known === undefined) return use(await read(), wrote);

  try {
    return await use(known, wrote);
  } catch (error) {
    if (written) throw error;
    const now = await read();
    if ((now === null) === (known === null)) throw error;

    return use(now, wrote);
  }
}

// The PR in its code integration, and the person in it.
interface Writer {
  repo: RepoCode;
  ref: ExternalRef;
  as: IdentityRef;
}

function textOf(body: Record<string, unknown>): string {
  const value = typeof body.text === 'string' ? body.text.trim() : '';
  if (value.length > MAX_TEXT) throw new DecisionError('el texto es demasiado largo');
  return value;
}

// A spec ronin wrote (/spec): its branch is ronin/<issue>/spec.
const SPEC_BRANCH = /^ronin\/(\d+)\/spec$/;
export const isSpecPr = (pr: Pick<Discussion, 'headRefName'>) => SPEC_BRANCH.test(pr.headRefName ?? '');

// A PR ronin didn't open is taken by the review's flow (fix-comments-external,
// domains/review/external.ts), its own by the issues'.
export async function askRonin(
  repo: string,
  target: Pick<DecisionTarget, 'prNumber' | 'issueNumber'> & { pr: Pick<DecisionTarget['pr'], 'author'> },
  login: string,
  kind: 'adjust' | 'answer',
  text: string,
  wake: Wake,
  botLogin: string,
): Promise<{ command: Command }> {
  const db = getDb()!;
  const { command } = await createCommand(db, { repo, number: target.prNumber, kind, args: { text }, requestedBy: login });
  const woken = same(target.pr.author, botLogin)
    ? wake(repo, [prResource(target.prNumber), ...(target.issueNumber !== undefined ? [issueResource(target.issueNumber)] : [])])
    : wake(repo, [prResource(target.prNumber)], ['review']);
  await woken.catch((error) => log.error(`tablero: no se pudo despertar el pull request #${target.prNumber}; lo toma el próximo tick`, error));
  log.info(`tablero: ${login} pidió ${kind} en ${repo}#${target.prNumber} (comando ${command.id})`);
  return { command };
}

// What's asked with the line comments of a review (#831): the fix-comments
// flow takes the PR's open threads, and the text as what was asked
// (apps/api/tick/steps/slice-pr.ts reads it by FIX_COMMENTS).
export const fixCommentsRequest = (text: string): string => (text ? `${FIX_COMMENTS}\n\n${text}` : FIX_COMMENTS);

// Where in the PR an adjustment from Archivos is: the file, and its lines
// in the PR's version (or in the one before), for the agent to find them.
function whereOf(body: Record<string, unknown>, files: PrFiles): string {
  const path = typeof body.path === 'string' ? body.path : '';
  if (!files.files.some((f) => f.path === path)) throw new DecisionError('el pull request no cambia ese archivo');
  if (body.subject === 'file') return `En \`${path}\`:`;
  const line = Number.isInteger(body.line) && (body.line as number) > 0 ? (body.line as number) : 0;
  const start = Number.isInteger(body.startLine) && (body.startLine as number) > 0 && (body.startLine as number) < line ? (body.startLine as number) : 0;
  if (!line) throw new DecisionError('esa línea no es del diff');
  const before = body.side === 'LEFT' ? ', en la versión anterior al pull request' : '';
  return `En \`${path}\`, ${start ? `líneas ${start}–${line}` : `línea ${line}`}${before}:`;
}

export function decidable(pr: Pick<Discussion, 'state' | 'isDraft' | 'headRefName'>): boolean {
  return pr.state === 'OPEN' && (!pr.isDraft || isSpecPr(pr));
}

const PENDING_DECISIONS = ['approve', 'adjust', 'close', 'notes'];

export async function runDecision(
  entry: RepoEntry,
  target: DecisionTarget,
  session: Session,
  body: Record<string, unknown>,
  botLogin: string,
  wake: Wake = async () => {},
): Promise<{ url?: string; issueUrl?: string; command?: Command; approvedHere?: boolean }> {
  const repo = entry.productRepo;
  const { prNumber, files, pr } = target;
  if (!decidable(pr)) throw new DecisionError('esto es solo para los pull requests abiertos que no son borrador');
  // Only approving, adjusting, closing and the notes write as the person; the rest never reads their review.
  if (!PENDING_DECISIONS.includes(String(body.decision))) return decide(null, null, (write) => write);
  const code = await codeOf(repo);
  const writer: Writer = { repo: code, ref: code.change(prNumber), as: await personIdentity(session.login, code) };
  const reviews = code.code.pendingReviews;

  return withKnown(
    target.pending,
    async () => (reviews ? reviews.pendingReview(writer.ref, writer.as) : null),
    (pending, wrote) => decide(writer, pending, wrote),
  );

  // Sent: the pending review with the verdict, or a review at once.
  async function send(w: Writer, pending: KnownPending | null, verdict: ReviewVerdict): Promise<{ url?: string }> {
    const reviews = w.repo.code.pendingReviews;
    const sent =
      pending && reviews
        ? await reviews.submitPendingReview(w.ref, w.as, verdict, '')
        : await w.repo.code.review(w.ref, { verdict, body: '', commitSha: files.headSha }, w.as);

    return sent.url ? { url: sent.url } : {};
  }

  async function discard(w: Writer, pending: KnownPending | null): Promise<void> {
    if (pending) await w.repo.code.pendingReviews?.discardPendingReview(w.ref, w.as);
  }

  async function approveHere(w: Writer, pending: KnownPending | null, wrote: <R>(write: Promise<R>) => Promise<R>): Promise<{ url?: string }> {
    const sent = pending ? await wrote(send(w, pending, 'comment')) : {};
    await withActiveRepo(entry, () => recordOwnApproval(prNumber, { sha: files.headSha, by: session.login, at: new Date().toISOString() }));
    log.info(`tablero: ${session.login} aprobó en ronin su propio pull request ${repo}#${prNumber} (${files.headSha.slice(0, 7)})`);
    return sent;
  }

  // A spec's adjustment is one more message of its conversation (#831): the
  // text, and the comments left in Archivos, which leave GitHub then.
  async function toSpec(w: Writer | null, pending: KnownPending | null, wrote: <R>(write: Promise<R>) => Promise<R>, text: string): Promise<{ url?: string }> {
    const db = getDb();
    const issue = SPEC_BRANCH.exec(pr.headRefName ?? '')?.[1];
    const open = issue ? await openSessionOf(db, repo, issue) : null;
    if (!open) throw new DecisionError('este spec no tiene una conversación abierta en ronin');

    const comments = (pending?.threads ?? []).flatMap((t) => {
      const where = t.subject === 'file' ? `En \`${t.path}\`:` : `En \`${t.path}\`, línea ${t.line ?? t.originalLine}:`;
      return t.comments.map((c) => `${where}\n${c.body}`);
    });
    const message = [text, ...comments].filter(Boolean).join('\n\n');
    if (!message) throw new DecisionError('escribe qué debería cambiar ronin');

    await addMessage(db, open, { author: session.login, text: message, status: 'queued' });
    if (w && pending) await wrote(discard(w, pending));
    await wakeSpec(db, open);
    log.info(`tablero: ${session.login} mandó un ajuste a la conversación del spec ${repo}#${issue}`);
    const url = conversationUrl(open);

    return url ? { url } : {};
  }

  // Every note, a comment of one review of the person's (one pending review,
  // sent at once); without pending reviews, each a comment on the diff. A
  // review half made goes: it would stay pending, theirs to find.
  async function sendNotes(w: Writer, notes: Note[]): Promise<{ sent: { url?: string }; posted: Array<Note & { commentId: number | null }> }> {
    const reviews = w.repo.code.pendingReviews;
    const posted: Array<Note & { commentId: number | null }> = [];
    if (!reviews) {
      for (const note of notes) {
        const comment = await w.repo.code.commentAs(w.ref, w.as, noteBody(note), spotOf(note.spot, files.headSha));
        posted.push({ ...note, commentId: w.repo.code.commentNumber(comment) });
      }

      return { sent: {}, posted };
    }

    try {
      for (const note of notes) {
        const comment = await reviews.addPendingComment(w.ref, w.as, spotOf(note.spot, files.headSha), noteBody(note));
        posted.push({ ...note, commentId: w.repo.code.commentNumber(comment) });
      }
    } catch (error) {
      await reviews.discardPendingReview(w.ref, w.as).catch(() => {});
      throw error;
    }
    const sent = await reviews.submitPendingReview(w.ref, w.as, 'comment', '');

    return { sent: sent.url ? { url: sent.url } : {}, posted };
  }

  async function decide(
    w: Writer | null,
    pending: KnownPending | null,
    wrote: <R>(write: Promise<R>) => Promise<R>,
  ): Promise<{ url?: string; issueUrl?: string; command?: Command; approvedHere?: boolean }> {
    switch (body.decision) {
      case 'approve': {
        // The person's pending comments go along with the approval; ronin
        // doesn't act on them (that's what an adjustment is for). On one's
        // own PR they go as a plain review, and the approval stays in ronin.
        // Theirs, and ronin writes as them: the connection's account is theirs.
        const own = sameIdentity(files.authorRef ?? null, w!.as) && sameIdentity(w!.as, w!.repo.code.actor.identity);
        const sent: { url?: string } = own ? await approveHere(w!, pending, wrote) : await wrote(send(w!, pending, 'approve'));
        // A spec: the approval is the go — ronin merges it and starts its
        // slices (discoverAssignedSpecs), no /auto-merge.
        if (isSpecPr(pr)) return sent;
        // Approved in ronin: merged once ready, by the sweep of what's
        // approved there (no label, #592); tried now, the tick tries again.
        if (own) {
          void withActiveRepo(entry, () => sweepOwnApproved()).catch((error) =>
            log.error(`aprobado en ronin: no se pudo mergear ${repo}#${prNumber} ahora; lo intenta el tick`, error),
          );
          return { ...sent, approvedHere: true };
        }
        // Merged once the checks pass: ronin's auto-merge, unless it's on
        // already or can't merge (conflicts). Straight to ronin (#446): the
        // model, its label and its answer, with what's missing, under the activity.
        if (pr.autoMerge || pr.mergeable === 'CONFLICTING') return sent;
        return { url: sent.url, command: await autoMergeDirect(entry, prNumber, session.login, true) };
      }
      case 'adjust': {
        const text = textOf(body);
        if (isSpecPr(pr)) return toSpec(w, pending, wrote, text);
        // A "/" first would read as the fix-comments request below.
        if (text.startsWith('/')) throw new DecisionError('para un comando de ronin usa Acciones');
        // With line comments, they're sent as a review and the fix-comments
        // flow takes them all, with the text as what was asked; without, the
        // text alone: the review-request flow.
        if (pending) {
          await wrote(send(w!, pending, 'comment'));
          return askRonin(repo, target, session.login, 'adjust', fixCommentsRequest(text), wake, botLogin);
        }
        if (!text) throw new DecisionError('escribe qué debería cambiar ronin');
        return wrote(askRonin(repo, target, session.login, 'adjust', text, wake, botLogin));
      }
      case 'adjust-line': {
        const text = textOf(body);
        if (!text) throw new DecisionError('escribe qué debería cambiar ronin');
        const asked = `${whereOf(body, files)}\n\n${text}`;
        if (isSpecPr(pr)) return toSpec(null, null, (write) => write, asked);
        return askRonin(repo, target, session.login, 'adjust', asked, wake, botLogin);
      }
      case 'answer': {
        const text = textOf(body);
        if (!text) throw new DecisionError('elige o escribe al menos una respuesta');
        if (isSpecPr(pr)) return toSpec(null, null, (write) => write, text);
        return askRonin(repo, target, session.login, 'answer', text, wake, botLogin);
      }
      case 'notes': {
        const notes = notesOf(body.notes, files);
        // Their own review on GitHub would go along, unseen: sent or discarded first.
        if (pending) throw new DecisionError('tienes una review pendiente en Archivos: envíala o descártala, y vuelve a enviar estos comentarios');
        const { sent, posted } = await wrote(sendNotes(w!, notes));
        const asked = posted.filter((n): n is Note & { commentId: number } => n.kind !== 'comment' && n.commentId !== null);
        if (!asked.length) return sent;

        const text = notesRequest(session.login, asked);
        // A spec's go to its conversation (#844), like any adjustment of it.
        if (isSpecPr(pr)) return { ...sent, ...(await toSpec(null, null, (write) => write, text)) };
        return { ...sent, ...(await askRonin(repo, target, session.login, 'adjust', text, wake, botLogin)) };
      }
      case 'close': {
        const reason = textOf(body);
        const issueNumber = body.closeIssue === true ? target.issueNumber : undefined;
        const closeIssue = issueNumber !== undefined ? await issueCloser(repo, issueNumber) : null;
        // The pending review first: it's what may be old, before anything else is written.
        if (pending) await wrote(discard(w!, pending));
        if (reason) await wrote(w!.repo.code.commentAs(w!.ref, w!.as, reason));
        // Left open, ronin blocks the issue: a slice without an open PR. Both at once (#504).
        const [, issue] = await Promise.all([wrote(w!.repo.code.closeChange(w!.ref, w!.as)), closeIssue ? closeIssue(w!.as) : null]);
        return issue ? { url: pr.url, issueUrl: issue.url } : { url: pr.url };
      }
      default:
        throw new DecisionError('no existe esa decisión');
    }
  }
}
