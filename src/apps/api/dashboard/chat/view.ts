import type { Db } from '@platform/db/db.js';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { EFFORTS, MODELS } from '@platform/config/settings.js';
import { agentModelsOf } from '@platform/agents/agent-models.js';
import { ACCEPTED, MAX_BYTES, MAX_FILES } from '@platform/agents/conversation/attachments.js';
import { agentModelName, repoAccount, repoAgent } from '@platform/agents/repo-agent.js';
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
  };
}

export async function modelsOf(entry: RepoEntry | null): Promise<ChatOptions['models']> {
  const { kind, account } = repoAccount(entry);
  const list = (await agentModelsOf(kind, account))?.models ?? [];
  if (list.length) return list.map((m) => ({ id: m.value, label: m.name, efforts: m.efforts, ...(m.older ? { older: true } : {}) }));

  // An account never read: ronin's names, which are Claude's.
  return kind === 'claude' ? MODELS.map((m) => ({ id: m, label: m, efforts: EFFORTS })) : [];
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

export async function sessionOf(db: Db, viewed: Viewed, login: string): Promise<ChatSessionView> {
  const { conversation, entry } = viewed;
  const [session, working] = conversation ? await Promise.all([getSession(db, conversation.id, login), workingOn(db, conversation.id, login)]) : [null, null];
  // The workspace's model may be a size (large): by the agent's name, as `options.models` and its process say it.
  const defaults = async () => ({ model: agentModelName(agentModelFor('chat'), entry), effort: agentEffortFor('chat') });
  const own = await (entry ? withActiveRepo(entry, defaults) : defaults());
  const measured = session && session.contextUsed !== null && session.contextWindow !== null;

  return {
    // Without a branch any more there's nothing to change, whatever they chose.
    mode: viewed.branch === null ? 'ask' : (session?.mode ?? 'ask'),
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

export async function viewOf(db: Db, viewed: Viewed, login: string, access: Access, before?: number): Promise<ChatView> {
  const { conversation, entry } = viewed;
  const canWrite = entry !== null && can(access, entry.productRepo, 'acciones');
  const items = [...new Set([...(conversation?.items ?? []), ...(viewed.items ?? [])])];
  const [{ messages, more }, cards, unread, session, models, blocked] = await Promise.all([
    conversation ? listMessages(db, conversation.id, login, { before }) : { messages: [], more: false },
    conversation ? listCards(db, conversation.id) : [],
    conversation ? unreadFor(db, conversation.id, login) : false,
    sessionOf(db, viewed, login),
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
    // What they asked of their session isn't a message: its line says it.
    messages: conversation ? messages.filter((m) => !isCommand(m)).map((m) => shown(conversation.id, m)) : [],
    actions: cardsAmong(cards, messages, more, before, login),
    blocked,
    more,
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
