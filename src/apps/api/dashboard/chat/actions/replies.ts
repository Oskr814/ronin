import { DomainError } from '@platform/errors.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { knownPending } from '@apps/api/dashboard/items/files.js';
import { filesContext, itemContext } from '@apps/api/dashboard/items/service.js';
import { filesActionFor, type Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';

// Answering the comments of a PR from the chat (#1080): each one, read again
// from the PR (never from what the message carried), and where its answer
// goes. A thread's goes in the thread: into the person's pending review if
// they have one, at once otherwise. A general comment or a review's text
// has no thread: it's answered with a new general comment that links it.

export interface Reply {
  comment: string;
  text: string;
  kind: 'thread' | 'comment' | 'review';
  author: string;
  // «cart.ts:12», «comentario general», «review».
  where: string;
  url?: string;
}

export interface Replies {
  replies: Reply[];
  // The person has a pending review: a thread's answer goes into it.
  pending: boolean;
}

const base = (path: string) => path.split('/').at(-1) ?? path;

// Null with why, for one that isn't of this PR.
export async function repliesOf(person: Person, row: Pick<ChatAction, 'item' | 'input'>): Promise<Replies | { why: string }> {
  // Held till the changes went (#1080): the answer about them says the commit that has them, which
  // GitHub links. Only the ones marked `change` (#1121); none marked, all, as before.
  const commit = typeof row.input.commit === 'string' ? row.input.commit : null;
  const given = (row.input.replies ?? []) as Array<{ comment: string; text: string; change?: boolean }>;
  const marked = given.some((r) => r.change === true);
  const asked = given.map(({ comment, text, change }) => ({
    comment,
    text: commit && (change === true || !marked) ? `${text}\n\nCommit: ${commit}` : text,
  }));
  const [files, ctx] = await Promise.all([filesContext(person.access, row.item), itemContext(person.access, row.item)]);
  const pr = ctx?.detail.pr;
  if (!files || !pr) return { why: 'Esa página ya no tiene un pull request.' };

  const replies: Reply[] = [];
  for (const { comment, text } of asked) {
    const thread = files.files.threads.find((t) => t.comments.some((c) => c.id === comment));
    const said = thread?.comments.find((c) => c.id === comment);
    const general = pr.comments.find((c) => c.id === comment);
    const review = pr.reviews?.find((r) => r.id === comment);
    if (thread && said) {
      const line = thread.line ?? thread.originalLine;
      replies.push({ comment, text, kind: 'thread', author: said.author, where: `${base(thread.path)}${line ? `:${line}` : ''}`, url: said.url });
    } else if (general) replies.push({ comment, text, kind: 'comment', author: general.author, where: 'comentario general', url: general.url });
    else if (review) replies.push({ comment, text, kind: 'review', author: review.author, where: 'review' });
    else return { why: `El comentario ${comment} no es de este pull request.` };
  }
  const pending = Boolean(await knownPending(person.session, files.entry.productRepo, files.prNumber));

  return { replies, pending };
}

// All go into the person's pending review: nothing goes out until they send it.
export const allPending = ({ replies, pending }: Replies) => pending && replies.every((r) => r.kind === 'thread');

// What the card shows whole: each answer under who and where.
export const repliesText = (replies: Reply[]) => replies.map((r) => `**${r.author || 'alguien'} · ${r.where}**\n\n${r.text}`).join('\n\n---\n\n');

// A general comment's or a review's answer says what it answers: a link, never a quote, which could mention someone.
function answerOf(r: Reply): string {
  const to = r.kind === 'review' ? `la review de ${r.author || 'alguien'}` : `el comentario de ${r.author || 'alguien'}`;

  return `${r.url ? `En respuesta a [${to}](${r.url}):` : `En respuesta a ${to}:`}\n\n${r.text}`;
}

export async function runReplies(person: Person, row: Pick<ChatAction, 'item' | 'input'>, wake?: Wake): Promise<{ url?: string }> {
  const read = await repliesOf(person, row);
  if ('why' in read) throw new DomainError(read.why, { status: 409 });

  let url: string | undefined;
  for (const r of read.replies) {
    const done =
      r.kind === 'thread'
        ? await filesActionFor(person, row.item, { action: 'reply', commentId: r.comment, text: r.text, review: read.pending }, wake)
        : await filesActionFor(person, row.item, { action: 'general', text: answerOf(r) }, wake);
    const at = (done as { url?: unknown }).url;
    if (typeof at === 'string' && at) url ??= at;
  }

  return url ? { url } : {};
}
