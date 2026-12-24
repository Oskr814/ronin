import type { AnswerMark } from '@domains/review/findings/answers.js';
import type { BlockCheck } from '@platform/state/local-state-types.js';
import type { Message } from '@ui/components/conversation/types.js';
import type { PrototypeRefShown } from '@ui/components/conversation/ref-label.js';
import type { PartState } from '@domains/chat/parts.js';
import type { ChatCard, ChatMode, ChatRef, ConversationKind, HistoryEntry } from '@domains/chat/types.js';

export type { ChatRef, CommentRef, PreviewElement, PreviewRef } from '@domains/chat/types.js';
import type { ChatActionView } from './actions/view.js';

export type { ChatActionView };

// What the dashboard's chat reads (#1079, #1078): GET /api/chat.

export interface ChatView {
  // Null: nobody wrote in it yet.
  id: string | null;
  kind: ConversationKind;
  title: string | null;
  // The repo ronin reads in it; null when the person sees none.
  repo: string | null;
  // The branch ronin may change from here; null while there's none.
  branch: string | null;
  canWrite: boolean;
  // A spec and its parts have one chat (#1209): its messages are all of theirs, but for what's folded.
  thread?: ChatThreadView;
  // Oldest first; `more`: there are earlier ones (`?before=<n>` of the first; in a spec's, its `id`).
  messages: ChatMessageView[];
  // ronin's cards (#1081): each after the message that asked for it, by `after` and `at`.
  actions: ChatActionView[];
  // Its work waits on a person (#1085): ronin says so in the conversation, by when it blocked.
  blocked: ChatBlockView | null;
  more: boolean;
  unread: boolean;
  session: ChatSessionView;
  options: ChatOptions;
}

// The chat of a spec and its parts (#1209).
export interface ChatThreadView {
  // The spec's page and title: the chat's, whichever of its pages is open.
  item: string;
  title: string;
  // How many parts it has.
  total: number;
  // The part of the page open, and the one in progress, by `key`.
  here: string;
  current: string | null;
  // The spec first.
  parts: ChatPartView[];
  // Every conversation it's made of: what the bus names when one changes.
  conversations: string[];
}

export interface ChatPartView {
  // `spec`, or its number.
  key: string;
  // «Parte 2».
  name: string;
  title: string;
  // «en curso», «mergeada», «espera la parte 2».
  says: string;
  state: PartState;
  // Its change is open.
  open: boolean;
  // Folded at the start of the chat.
  closed: boolean;
  // The item its page opens; null while it has none.
  page: string | null;
  items: string[];
  // How many messages it folds.
  messages: number;
}

// GET /api/chat/part: a closed part, unfolded.
export interface ChatPartRead {
  summary: string | null;
  messages: ChatMessageView[];
  actions: ChatActionView[];
}

// A blocked work, as the head of its page says it, and its kind (BlockCause): what ronin asks for.
export interface ChatBlockView {
  // Null when ronin didn't keep when: it goes last.
  at: string | null;
  reason: string | null;
  cause: string | null;
  // The question, or the part of the log, that goes with it.
  excerpt: string | null;
  // The checks that fail, when it blocked on them.
  checks?: BlockCheck[];
}

// What a message points at: what a person adds to theirs, or the spec's prototype they asked it on (#931).
export type ShownRef = ChatRef | PrototypeRefShown;

// A message as every conversation with ronin shows it, and what's the chat's own.
export interface ChatMessageView extends Message {
  // Its number in the chat; 0, one of the issue's spec or its prototypes (spec/thread.ts).
  n: number;
  // Who wrote it; null for ronin's and the conversation's own lines.
  login: string | null;
  // Whose session answers: ronin's answer to each person.
  replyTo: number | null;
  // In a spec's chat (#1209), the conversation it's in and the part it was written from.
  conversation?: string;
  part?: string;
  mode?: ChatMode;
  skill?: string;
  refs?: ShownRef[];
  card?: ChatCard;
  // A preview that didn't come up (#1082): its log and Volver a intentar.
  preview?: ChatPreviewFailure;
  // An analysis asked here ended (#1149): how many findings it left, a chip to each.
  findings?: ChatFindingsLeft;
  // The answer to a question that marked the code (#1149, part 5): a chip to each mark, and
  // the person's message it answers, which names the answer in Archivos.
  marks?: { answerTo: number; marks: AnswerMark[] };
}

// A finding as a chip of the chat goes to it: where it is.
export interface FindingPlace {
  id: string;
  path: string;
  line: number;
}

// What ronin says when an analysis asked in the chat ends (#1149, part 3).
export interface ChatFindingsLeft {
  // The findings it left open; the first in the order it found them, the gravest.
  count: number;
  first?: FindingPlace;
  // Its possible errors, said first.
  bugs: FindingPlace[];
  // What the person asked to look at above all, and how many are about it.
  focus?: string;
  onFocus?: number;
  // Of the new commits only (part 4): how many it read, and of the findings
  // that were there, how many a commit fixed and how many still hold.
  commits?: number;
  fixed?: number;
  still?: number;
  // It couldn't: why.
  error?: string;
}

// What a failed preview's message keeps, and the page draws under it.
export interface ChatPreviewFailure {
  command: string;
  // Its PR, as the page names it: what Volver a intentar asks on.
  item: string;
  app?: string;
  why: string;
  // The log's last lines, as the worker kept them.
  log: string[];
  // The variables the app says it lacks (#1162): their fields go under the message.
  missing?: string[];
  // Who asked for it again from the message.
  retriedBy?: string;
}

// The session of whoever looks.
export interface ChatSessionView {
  mode: ChatMode;
  // The agent connection it runs with (#1302): the one chosen, or the workspace's default; null without one.
  agent: string | null;
  // About how many tokens another agent gets if it doesn't go on with the session: what was said.
  handover: number;
  // What it runs with: what they chose, or the workspace's; '' when that's the agent's own default.
  model: string;
  effort: string;
  // Tokens; null while the agent doesn't say.
  context: { used: number; window: number } | null;
  // The answer to them under way, by its number.
  working: number | null;
  // Why theirs waits, as the page says it.
  waiting: string | null;
}

// What PATCH /api/chat/session answers: the conversation, made if it wasn't, and the session as it is now.
export interface ChatSessionChosen {
  conversation: string;
  session: ChatSessionView;
}

export interface ChatOptions {
  // The models of the connection it runs with; `provider`, when a gateway says who serves it (#1302).
  // `removed`: it isn't one of the connection's used models any more (#1353); only the session's own.
  models: Array<{ id: string; label: string; efforts: string[]; older?: boolean; provider?: string; removed?: boolean }>;
  // The agent connections of its workspace (#1302), to choose from: `how`
  // it connects; `why` it can't take the conversation now, or null.
  // `keeps`: whether moving to it goes on with the same session (#1302, domains/chat/switch.ts).
  agents: Array<{ id: string; name: string; agent: string; how: 'subscription' | 'gateway' | 'account'; default: boolean; why: string | null; keeps: boolean }>;
  // The skills it offers with «/»; `changes`: only in Cambiar.
  skills: Array<{ name: string; description: string; changes: boolean }>;
  // What the person may ask of their own session: Compactar and Limpiar.
  context: { compact: boolean; clear: boolean };
  change: { allowed: boolean; reason: string | null };
  files: { max: number; maxBytes: number; types: string[] };
}

// A message sent. `editMs`: how long it can be taken back to edit it (#1356).
export interface ChatSent {
  conversation: string;
  n: number;
  editMs?: number;
}

export interface ChatHistory {
  conversations: HistoryEntry[];
  more: boolean;
}
