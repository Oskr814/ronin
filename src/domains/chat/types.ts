import type { Attachment } from '@platform/agents/conversation/attachments.js';
import type { Step } from '@platform/agents/conversation/step-log.js';

// The chat with ronin (#1079), as its tables keep it (store.ts).

export type ConversationKind = 'item' | 'workspace';

export interface Conversation {
  id: string;
  kind: ConversationKind;
  // The item's; in a workspace's, the one ronin reads.
  repo: string | null;
  // Only a workspace's: whose it is, the only one who sees it.
  workspaceId: string | null;
  owner: string | null;
  title: string | null;
  // The items that open it, by their dashboard id.
  items: string[];
  createdAt: string;
  activeAt: string;
}

// An item of the dashboard, with the others its conversation may already be under.
export interface ItemPlace {
  item: string;
  kind: 'issue' | 'change' | 'request';
  // An issue's PRs; a PR's issue; a request's (P-12), its issue first, once it has one.
  related: string[];
}

export type ChatMode = 'ask' | 'change';

// As every conversation with ronin has them (ui/components/conversation/types.ts).
export type ChatStatus = 'queued' | 'told' | 'taken' | 'working' | 'done' | 'failed' | 'notice';

// What a message refers to (#1080). Lines, by where they are. A comment, by
// its id and with what the person saw of it: ronin reads it as data, and
// what it does with it (reply, resolve) reads the change again.
export type ChatRef = CommentRef | PreviewRef | FindingRef | { kind: 'code'; path: string; from: number; to: number; sha: string };

// A finding on the PR's code (#1149, part 3), added from its card in
// Archivos: what the agent needs to talk about it without going to look.
// The API fills it from the finding kept; only `around` comes from the page.
export interface FindingRef {
  kind: 'finding';
  id: string;
  pr: number;
  path: string;
  side: 'new' | 'old';
  from: number;
  to: number;
  // Its kind (bug, risk…): the agent reads it, the chip names it.
  finding: string;
  title: string;
  text: string;
  // What the review suggests, and its code.
  fix?: string;
  fixCode?: string;
  // The piece of its first line it's about; none, the whole line.
  snippet?: string;
  // The head it was last placed at.
  sha: string;
  // A few lines of the diff around it, as the page showed them.
  around?: string;
}

// Written from the preview (#1084): the app's page the person was on, and the
// element of it they pointed at. Its text is the app's: data for ronin.
export interface PreviewRef {
  kind: 'preview';
  // The path and query, never a host.
  page: string;
  element?: PreviewElement;
}

export interface PreviewElement {
  // Its tag and text, and where it comes from when the app's development build says.
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

export interface CommentRef {
  kind: 'comment';
  // A comment of a thread of the code, a general comment, or a review's text.
  source: 'thread' | 'comment' | 'review';
  // The one a reply goes to: `review-comment:<n>`, `<n>` or `review:<n>`.
  id: string;
  // A thread's, to resolve it: `thread:<node>`.
  thread?: string;
  author: string;
  // A thread's place in the code.
  path?: string;
  line?: number;
  url?: string;
  // What it said: a thread's comments in order, or the one.
  said: Array<{ author: string; body: string }>;
}

// What ronin proposes, for a person to confirm or choose.
export interface ChatCard {
  kind: 'confirm' | 'options';
  title: string;
  body?: string;
  options: Array<{ id: string; label: string; primary?: boolean }>;
  state: 'open' | 'done' | 'cancelled' | 'failed';
  chosen?: string;
  result?: { text: string; href?: string };
  // What runs when it's confirmed, by its name (#1081).
  action?: { name: string; args: unknown };
}

// An action the page offered who wrote a message (#1081), and the item it acts on.
export interface ChatOffer {
  action: string;
  item: string;
}

export interface ChatMessage {
  n: number;
  kind: 'person' | 'ronin' | 'system';
  author: string | null;
  sessionLogin: string | null;
  replyTo: number | null;
  text: string;
  status: ChatStatus;
  mode: ChatMode | null;
  skill: string | null;
  steps: Step[];
  attachments: Attachment[];
  refs: ChatRef[];
  pageUrl: string | null;
  card: ChatCard | null;
  event: { code: string; data?: unknown } | null;
  visibleTo: string | null;
  createdAt: string;
  endedAt: string | null;
  // A person's: what the page offered them when they sent it; null when nothing was read.
  offered?: ChatOffer[] | null;
  // Just sent: whoever wrote it can still take it back, and ronin doesn't read it yet (#1356).
  held?: boolean;
}

export type NewMessage = Pick<ChatMessage, 'kind' | 'text' | 'status'> &
  Partial<
    Pick<
      ChatMessage,
      'author' | 'sessionLogin' | 'replyTo' | 'mode' | 'skill' | 'attachments' | 'refs' | 'pageUrl' | 'card' | 'event' | 'visibleTo' | 'offered'
    >
  > & {
    // The page's own id of it: the same one again isn't written twice.
    clientId?: string;
    // How long it waits before ronin reads it, for them to edit it.
    holdMs?: number;
  };

export type MessagePatch = Partial<Pick<ChatMessage, 'text' | 'status' | 'steps' | 'card' | 'event'>>;

export interface ChatSession {
  conversationId: string;
  login: string;
  status: 'idle' | 'starting' | 'open';
  pid: number | null;
  // Who the process is, beyond its pid (workers/process.ts).
  pidMark: string | null;
  agent: string | null;
  agentSession: string | null;
  checkout: string | null;
  // Null: the conversation's default (view.ts).
  mode: ChatMode | null;
  // Null: the workspace's.
  model: string | null;
  effort: string | null;
  // The agent connection chosen (#1302); null: the workspace's default agent.
  connectionId: string | null;
  // Tokens; null while the agent doesn't say.
  contextUsed: number | null;
  contextWindow: number | null;
  contextFrom: number;
  toldN: number;
  readN: number;
  // Why it waits, as the page says it; null when it doesn't.
  waiting: { text: string } | null;
  agentMs: number;
  error: string | null;
  activeAt: string;
}

export type SessionPatch = Partial<Omit<ChatSession, 'conversationId' | 'login' | 'pidMark' | 'readN' | 'activeAt'>> & { active?: true };

// What worker.ts and the process it starts are asked for: a person's session
// of a conversation, on the code of `repo`, and the open branch its item has.
export interface ChatDaemonRequest {
  repo: string;
  conversation: string;
  login: string;
  branch: string | null;
}

// What a session's process is told while it's up: to stop the answer under
// way, to make room for another session, or the branch its item has now.
export interface ChatControl {
  conversation: string;
  login: string;
  stop?: true;
  pause?: true;
  branch?: string | null;
  // The agent connection chosen now (#1302): a process on another one ends after its turn.
  connection?: string | null;
}

// What the conversation is about, as its agent reads it (about.ts).
export interface ItemText {
  key: string;
  title: string;
  body: string;
  url: string | null;
  comments: Array<{ author: string | null; at: string; body: string }>;
}

export interface ChangeText {
  key: string;
  title: string;
  body: string;
  // Its branch is in another repo: its code isn't in the checkout.
  fromFork: boolean;
  files: Array<{ path: string; status: string; additions: number; deletions: number; patch?: string }>;
}

export interface About {
  items: ItemText[];
  // The person's request it's about (P-12, #1467): its agent reads it with read.requests.
  request?: string;
  change: ChangeText | null;
}

// A person's own conversation, as their history lists it.
export interface HistoryEntry {
  id: string;
  title: string | null;
  activeAt: string;
  unread: boolean;
  // Still being answered.
  busy: boolean;
}
