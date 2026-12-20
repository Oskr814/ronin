import type { Db } from '@platform/db/db.js';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { ACCEPTED, MAX_BYTES, MAX_FILES } from '@platform/agents/conversation/attachments.js';
import { repoAgent } from '@platform/agents/repo-agent.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { isCommand } from '@domains/chat/constants.js';
import { skillPlace, skillsFor } from '@domains/chat/skills.js';
import { getSession, listMessages, unreadFor, workingOn } from '@domains/chat/store.js';
import { listCards, type ChatAction } from '@domains/chat/actions/store.js';
import type { ChatMessage, Conversation, ConversationKind } from '@domains/chat/types.js';
import { chatActionView, type ChatActionView } from './actions/view.js';
import { blockedOf } from './blocked.js';
import { chatModelName, modelsOf } from './models.js';
import { findingsLeftOfMessage } from './analysis-note.js';
import { marksOfConversation, type AnswerMark } from '@domains/review/findings/answers.js';
import { previewFailureOf } from './preview-failed.js';
import type { ChatMessageView, ChatOptions, ChatSessionView, ChatView } from './types.js';

// A conversation as whoever asks sees it: its messages, their own session
// of ronin and what they can choose. One nobody wrote in yet looks the
// same, empty: the page draws both alike.

export interface Viewed {
  conversation: Conversation | null;
  kind: ConversationKind;
  // The repo whose agent answers; null when the person sees none.
  entry: RepoEntry | null;
  branch: string | null;
  // Whether the item is a PR: what's said when it has no open branch.
  change: boolean;
  // Its branch is in a fork: ronin can't write there.
  fork?: boolean;
  // An item's, before anybody wrote: the item and the ones its conversation will be under.
  items?: string[];
}

function shown(conversation: string, m: ChatMessage): ChatMessageView {
  const preview = previewFailureOf(m);
  const findings = findingsLeftOfMessage(m);

  return {
    id: String(m.n),
    n: m.n,
    author: m.author ?? 'ronin',
    login: m.author,
    fromAgent: m.kind !== 'person',
    at: m.createdAt,
    // A skill asked for shows as it was written: «/review-pr» and the rest.
    text: m.kind === 'person' && m.skill ? [`/${m.skill}`, m.text].filter(Boolean).join(' ') : m.text,
    status: m.status,
    replyTo: m.replyTo,
    ...(m.steps.length ? { steps: m.steps } : {}),
    // Never where a file is kept; one already deleted doesn't open.
    ...(m.attachments.length
      ? { files: m.attachments.map(({ name, size, path }, i) => ({ name, size, ...(path ? { href: `/api/chat/${conversation}/files/${m.n}/${i}` } : {}) })) }
      : {}),
    ...(m.mode ? { mode: m.mode } : {}),
    ...(m.skill ? { skill: m.skill } : {}),
    ...(m.refs.length ? { refs: m.refs } : {}),
    ...(m.card ? { card: m.card } : {}),
    ...(preview ? { preview } : {}),
    ...(findings ? { findings } : {}),
  };
}

export function changeOf({ kind, branch, change, fork }: Viewed, canWrite: boolean): ChatOptions['change'] {
  if (!canWrite) return { allowed: false, reason: PERM_REFUSAL.acciones };
  // In the open branch's workshop, as the PR's companion changes it.
  if (branch !== null) return { allowed: true, reason: null };
  if (fork) return { allowed: false, reason: 'Su rama es de un fork.' };
  if (kind === 'workspace') return { allowed: false, reason: 'Solo en un issue o en un cambio con rama.' };

  return { allowed: false, reason: change ? 'Su rama ya no está abierta.' : 'Este issue todavía no tiene rama.' };
}

// What the person may ask of their own session: compacting it takes an
// agent that can; a new context, an item's conversation (in a workspace's,
// a new conversation is that).
export function contextOptions({ kind, entry }: Viewed, canWrite: boolean): ChatOptions['context'] {
  return { compact: canWrite && Boolean(repoAgent(entry).compacts), clear: canWrite && kind === 'item' };
}

export async function sessionOf(db: Db, viewed: Viewed, login: string, canWrite: boolean): Promise<ChatSessionView> {
  const { conversation, entry } = viewed;
  const [session, working] = conversation ? await Promise.all([getSession(db, conversation.id, login), workingOn(db, conversation.id, login)]) : [null, null];
  // The workspace's model may be a size (large): by the agent's name, as `options.models` and its process say it.
  const defaults = async () => ({ model: await chatModelName(agentModelFor('chat'), entry), effort: agentEffortFor('chat') });
  const own = await (entry ? withActiveRepo(entry, defaults) : defaults());
  const measured = session && session.contextUsed !== null && session.contextWindow !== null;

  return {
    // Cambiar unless they chose Preguntar (#1160). Where ronin can't change
    // the branch, or there's none any more, whatever they chose.
    mode: changeOf(viewed, canWrite).allowed ? (session?.mode ?? 'change') : 'ask',
    model: session?.model ?? own.model,
    effort: session?.effort ?? own.effort,
    context: measured ? { used: session.contextUsed!, window: session.contextWindow! } : null,
    working,
    waiting: session?.waiting?.text ?? null,
  };
}

// The cards among the page of messages read (#1081): after its first, before `before`.
function cardsAmong(cards: ChatAction[], messages: ChatMessage[], more: boolean, before: number | undefined, login: string): ChatActionView[] {
  const from = more ? messages[0]?.n : undefined;
  const after = (card: ChatAction) => card.messageN ?? Number.MAX_SAFE_INTEGER;

  return cards
    .filter((card) => (from === undefined || after(card) >= from) && (before === undefined || after(card) < before))
    .map((card) => chatActionView(card, login));
}

// The marks an answer left on the code (#1149, part 5), under ronin's last message answering that question.
function withMarks(messages: ChatMessageView[], marked: Map<number, AnswerMark[]>): ChatMessageView[] {
  if (!marked.size) return messages;

  const last = new Map<number, string>();
  for (const m of messages) if (m.fromAgent && m.replyTo !== null && marked.has(m.replyTo)) last.set(m.replyTo, m.id);

  return messages.map((m) =>
    m.replyTo !== null && last.get(m.replyTo) === m.id ? { ...m, marks: { answerTo: m.replyTo, marks: marked.get(m.replyTo)! } } : m,
  );
}

// What's said in a conversation, as `login` sees it: a page of its messages, and the cards among them.
export type Talk = Pick<ChatView, 'messages' | 'actions' | 'more'>;

export async function talkOf(db: Db, conversation: Conversation | null, login: string, before?: number): Promise<Talk> {
  if (!conversation) return { messages: [], actions: [], more: false };

  const [{ messages, more }, cards, marked] = await Promise.all([
    listMessages(db, conversation.id, login, { before }),
    listCards(db, conversation.id),
    marksOfConversation(db, conversation.id),
  ]);
  const said = messages.filter((m) => !isCommand(m)).map((m) => shown(conversation.id, m));

  return {
    // What they asked of their session isn't a message: its line says it.
    messages: withMarks(said, marked),
    actions: cardsAmong(cards, messages, more, before, login),
    more,
  };
}

export async function viewOf(db: Db, viewed: Viewed, login: string, access: Access, before?: number): Promise<ChatView> {
  const { conversation, entry } = viewed;
  const canWrite = entry !== null && can(access, entry.productRepo, 'acciones');
  const items = [...new Set([...(conversation?.items ?? []), ...(viewed.items ?? [])])];
  const [talk, unread, session, models, blocked] = await Promise.all([
    talkOf(db, conversation, login, before),
    conversation ? unreadFor(db, conversation.id, login) : false,
    sessionOf(db, viewed, login, canWrite),
    modelsOf(entry),
    viewed.kind === 'item' ? blockedOf(access, entry?.productRepo ?? null, items) : null,
  ]);

  return {
    id: conversation?.id ?? null,
    kind: viewed.kind,
    title: conversation?.title ?? null,
    repo: entry?.productRepo ?? null,
    branch: viewed.branch,
    canWrite,
    ...talk,
    blocked,
    unread,
    session,
    options: {
      models,
      skills: skillsFor(skillPlace(viewed.kind, viewed.branch)),
      context: contextOptions(viewed, canWrite),
      change: changeOf(viewed, canWrite),
      files: { max: MAX_FILES, maxBytes: MAX_BYTES, types: ACCEPTED },
    },
  };
}
