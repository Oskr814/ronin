import type { ChatMessage } from '@domains/chat/types.js';
import type { AnswerMark } from '@domains/review/findings/answers.js';
import { findingsLeftOfMessage } from './analysis-note.js';
import { previewFailureOf } from './preview-failed.js';
import type { ChatMessageView, ChatView } from './types.js';

// A message of the chat as the page draws it, for a conversation read alone
// (view.ts) and for a spec's, read together with its parts' (thread.ts).

// What's said in a conversation, as `login` sees it: a page of its messages, and the cards among them.
export type Talk = Pick<ChatView, 'messages' | 'actions' | 'more'>;

export function shown(conversation: string, m: ChatMessage): ChatMessageView {
  const preview = previewFailureOf(m);
  const findings = findingsLeftOfMessage(m);

  return {
    id: String(m.n),
    n: m.n,
    author: m.author ?? 'ronin',
    login: m.author,
    fromAgent: m.kind !== 'person',
    at: m.createdAt,
    ...(m.endedAt ? { endedAt: m.endedAt } : {}),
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

// The marks an answer left on the code (#1149, part 5), under ronin's last message answering that question.
export function withMarks(messages: ChatMessageView[], marked: Map<number, AnswerMark[]>): ChatMessageView[] {
  if (!marked.size) return messages;

  const last = new Map<number, string>();
  for (const m of messages) if (m.fromAgent && m.replyTo !== null && marked.has(m.replyTo)) last.set(m.replyTo, m.id);

  return messages.map((m) =>
    m.replyTo !== null && last.get(m.replyTo) === m.id ? { ...m, marks: { answerTo: m.replyTo, marks: marked.get(m.replyTo)! } } : m,
  );
}
