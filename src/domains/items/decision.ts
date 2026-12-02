import { sameLogin } from '@platform/github/login.js';
import type { Discussion } from '@platform/github/github.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import type { PrFiles, Wake } from './types.js';
import {
  addReviewThread,
  closeIssue,
  closePr,
  commentOnIssue,
  discardReview,
  pendingReview,
  startReview,
  submitReview,
  type DiffSpot,
  type PendingReview,
} from '@platform/github/github-as-user.js';
import { DomainError } from '@platform/errors.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { createCommand, type Command } from '@platform/commands/store.js';
import { recordOwnApproval } from '@platform/state/local-state.js';
import { autoMergeDirect } from './actions.js';
import { sweepOwnApproved } from '../commands/auto-merge.js';
import { withPending } from './pending.js';
import { addMessage } from '@domains/spec/store-messages.js';
import { openSessionOf } from '@domains/spec/store.js';
import { wake as wakeSpec } from '@domains/spec/lifecycle.js';
import { conversationUrl } from '@domains/spec/milestones.js';

// What's decided about a PR ronin opened, from its page (#195), as whoever
// is logged in (platform/github/github-as-user.ts): merge it, ask ronin for an adjustment, or
// close it. Each is what the person would do on GitHub — an approval, a
// comment mentioning ronin, closing the PR — so ronin reacts the way it
// already does: /auto-merge, the review-request flow, /fix-comments.
//
// An adjustment in words or the answers to its questions go straight to
// ronin instead (#446), when there's a database: a command, which the PR's
// review-request run takes as one more mention (platform/commands/
// mentions.ts), and `wake` starts that run now instead of waiting for a
// webhook. Nothing is written on GitHub; the answer is on the item's page.
// With line comments from Archivos it stays a review on GitHub: those live
// on the code.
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
  spot: Omit<DiffSpot, 'commitId'>;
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
const AUTO_MERGE_LABEL = 'ronin:auto-merge';
const same = sameLogin;

export interface DecisionTarget {
  prNumber: number;
  // The issue it closes, if it has one: closing the PR can close it too.
  issueNumber?: number;
  files: PrFiles;
  pr: Discussion;
  // The person's pending review as the dashboard keeps it (#504); without
  // it, it's read from GitHub first.
  pending?: PendingReview | null;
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
async function askRonin(
  repo: string,
  target: DecisionTarget,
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
  wake?: Wake,
): Promise<{ url?: string; autoMergeUrl?: string; issueUrl?: string; command?: Command; approvedHere?: boolean }> {
  const repo = entry.productRepo;
  const { prNumber, files, pr } = target;
  if (!decidable(pr)) throw new DecisionError('esto es solo para los pull requests abiertos que no son borrador');
  // Only approving, adjusting and closing carry the pending review; the rest never reads it.
  if (!PENDING_DECISIONS.includes(String(body.decision))) return decide(null, (write) => write);
  return withPending(
    target.pending,
    () => pendingReview(session.token, repo, prNumber),
    (pending, wrote) => decide(pending, wrote),
  );

  async function approveHere(pending: PendingReview | null, wrote: <R>(write: Promise<R>) => Promise<R>): Promise<{ url?: string }> {
    const sent = pending
      ? await wrote(submitReview(session.token, repo, { prId: files.prId, commitId: files.headSha, pendingId: pending.id, event: 'COMMENT', body: '' }))
      : {};
    await withActiveRepo(entry, () => recordOwnApproval(prNumber, { sha: files.headSha, by: session.login, at: new Date().toISOString() }));
    log.info(`tablero: ${session.login} aprobó en ronin su propio pull request ${repo}#${prNumber} (${files.headSha.slice(0, 7)})`);
    return sent;
  }

  // A spec's adjustment is one more message of its conversation (#831): the
  // text, and the comments left in Archivos, which leave GitHub then.
  async function toSpec(pending: PendingReview | null, wrote: <R>(write: Promise<R>) => Promise<R>, text: string): Promise<{ url?: string }> {
    const db = getDb();
    const issue = SPEC_BRANCH.exec(pr.headRefName ?? '')?.[1];
    const open = db && issue ? await openSessionOf(db, repo, issue) : null;
    if (!db || !open) throw new DecisionError('este spec no tiene una conversación abierta en ronin');

    const comments = (pending?.threads ?? []).flatMap((t) => {
      const where = t.subject === 'file' ? `En \`${t.path}\`:` : `En \`${t.path}\`, línea ${t.line ?? t.originalLine}:`;
      return t.comments.map((c) => `${where}\n${c.body}`);
    });
    const message = [text, ...comments].filter(Boolean).join('\n\n');
    if (!message) throw new DecisionError('escribe qué debería cambiar ronin');

    await addMessage(db, open, { author: session.login, text: message, status: 'queued' });
    if (pending) await wrote(discardReview(session.token, repo, pending.id));
    await wakeSpec(db, open);
    log.info(`tablero: ${session.login} mandó un ajuste a la conversación del spec ${repo}#${issue}`);
    const url = conversationUrl(open);

    return url ? { url } : {};
  }

  async function decide(
    pending: PendingReview | null,
    wrote: <R>(write: Promise<R>) => Promise<R>,
  ): Promise<{ url?: string; autoMergeUrl?: string; issueUrl?: string; command?: Command; approvedHere?: boolean }> {
    switch (body.decision) {
      case 'approve': {
        // The person's pending comments go along with the approval; ronin
        // doesn't act on them (that's what an adjustment is for). On one's
        // own PR they go as a plain review, and the approval stays in ronin.
        const own = same(pr.author, session.login) && same(session.login, botLogin);
        const sent: { url?: string } = own
          ? await approveHere(pending, wrote)
          : await wrote(
              submitReview(session.token, repo, {
                prId: files.prId,
                commitId: files.headSha,
                ...(pending ? { pendingId: pending.id } : {}),
                event: 'APPROVE',
                body: '',
              }),
            );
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
        // Merged once the checks pass: ronin's /auto-merge, unless it's on
        // already or can't merge (conflicts). It answers with what's missing.
        if (pr.labels.includes(AUTO_MERGE_LABEL) || pr.mergeable === 'CONFLICTING') return sent;
        // Straight to ronin (#446): the label and its answer under the activity.
        if (wake && getDb()) return { url: sent.url, command: await autoMergeDirect(entry, prNumber, session.login, true) };
        const auto = await commentOnIssue(session.token, repo, prNumber, `@${botLogin} /auto-merge`);
        return { url: sent.url, autoMergeUrl: auto.url };
      }
      case 'adjust': {
        const text = textOf(body);
        if (isSpecPr(pr)) return toSpec(pending, wrote, text);
        // After the mention, a "/" would read as one of its commands.
        if (text.startsWith('/')) throw new DecisionError('para un comando de ronin usa Acciones');
        // With line comments, they're sent as a review and /fix-comments takes
        // them all, with the text as its trigger comment; without, the text
        // alone is a mention: the review-request flow.
        if (pending) {
          await wrote(submitReview(session.token, repo, { prId: files.prId, commitId: files.headSha, pendingId: pending.id, event: 'COMMENT', body: '' }));
          return commentOnIssue(session.token, repo, prNumber, `@${botLogin} /fix-comments${text ? `\n\n${text}` : ''}`);
        }
        if (!text) throw new DecisionError('escribe qué debería cambiar ronin');
        if (wake && getDb()) return wrote(askRonin(repo, target, session.login, 'adjust', text, wake, botLogin));
        return wrote(commentOnIssue(session.token, repo, prNumber, `@${botLogin} ${text}`));
      }
      case 'adjust-line': {
        const text = textOf(body);
        if (!text) throw new DecisionError('escribe qué debería cambiar ronin');
        const asked = `${whereOf(body, files)}\n\n${text}`;
        if (isSpecPr(pr)) return toSpec(null, (write) => write, asked);
        if (wake && getDb()) return askRonin(repo, target, session.login, 'adjust', asked, wake, botLogin);
        return commentOnIssue(session.token, repo, prNumber, `@${botLogin} ${asked}`);
      }
      case 'answer': {
        const text = textOf(body);
        if (!text) throw new DecisionError('elige o escribe al menos una respuesta');
        if (isSpecPr(pr)) return toSpec(null, (write) => write, text);
        if (wake && getDb()) return askRonin(repo, target, session.login, 'answer', text, wake, botLogin);
        return commentOnIssue(session.token, repo, prNumber, `@${botLogin} ${text}`);
      }
      case 'notes': {
        const notes = notesOf(body.notes, files);
        // Their own review on GitHub would go along, unseen: sent or discarded first.
        if (pending) throw new DecisionError('tienes una review pendiente en Archivos: envíala o descártala, y vuelve a enviar estos comentarios');
        const review = await wrote(startReview(session.token, repo, files.prId, files.headSha));
        const posted: Array<Note & { commentId: number | null }> = [];
        try {
          for (const note of notes) {
            const { commentId } = await wrote(addReviewThread(session.token, repo, review, { ...note.spot, commitId: files.headSha }, noteBody(note)));
            posted.push({ ...note, commentId });
          }
        } catch (error) {
          // Half a review would stay pending, theirs to find: it goes.
          await discardReview(session.token, repo, review).catch(() => {});
          throw error;
        }
        const sent = await wrote(
          submitReview(session.token, repo, { prId: files.prId, commitId: files.headSha, pendingId: review, event: 'COMMENT', body: '' }),
        );
        const asked = posted.filter((n): n is Note & { commentId: number } => n.kind !== 'comment' && n.commentId !== null);
        if (!asked.length) return sent;

        const text = notesRequest(session.login, asked);
        if (wake && getDb() && !isSpecPr(pr)) return { ...sent, ...(await askRonin(repo, target, session.login, 'adjust', text, wake, botLogin)) };
        const mention = await commentOnIssue(session.token, repo, prNumber, `@${botLogin} ${text}`);
        return { url: mention.url ?? sent.url };
      }
      case 'close': {
        const reason = textOf(body);
        // The pending review first: it's what may be old, before anything else is written.
        if (pending) await wrote(discardReview(session.token, repo, pending.id));
        if (reason) await wrote(commentOnIssue(session.token, repo, prNumber, reason));
        // Left open, ronin blocks the issue: a slice without an open PR. Both at once (#504).
        const issueNumber = body.closeIssue === true ? target.issueNumber : undefined;
        const [closed, issue] = await Promise.all([
          wrote(closePr(session.token, repo, prNumber)),
          issueNumber !== undefined ? closeIssue(session.token, repo, issueNumber) : null,
        ]);
        return issue ? { url: closed.url, issueUrl: issue.url } : closed;
      }
      default:
        throw new DecisionError('no existe esa decisión');
    }
  }
}
