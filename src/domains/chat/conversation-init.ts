import type { Db } from '@platform/db/db.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import type { ChatAsked } from './actions/session.js';
import type { ChangeOps } from './change.js';
import type { ChatMessage, ChatMode, ChatSession, Conversation } from './types.js';

// What a person's session of ronin (conversation.ts) is made with: its
// agent, and what its process gives it.

export interface ChatAgent {
  readonly sessionId: string | null;
  // Whether the next turn starts the agent's process: then it's told the key again.
  readonly starting: boolean;
  // `onEdit`: each file it writes, in Cambiar.
  ask(text: string, onStep: (line: string) => void, hooks?: TurnHooks, onEdit?: (path: string) => void): Promise<TurnResult>;
  tell(text: string): boolean;
  follow(onStep: (line: string) => void, hooks?: TurnHooks, onEdit?: (path: string) => void): Promise<TurnResult>;
  // Its session goes on with a summary of what came before; not every agent can.
  compact?(): Promise<TurnResult>;
  interrupt(): void;
  stop(): Promise<void>;
}

// Null: the workspace's. `mode`, the turn's: in Cambiar the agent may edit.
export type AgentChoice = Pick<ChatSession, 'model' | 'effort'> & { mode?: ChatMode };

export interface ChatInit {
  db: Db;
  conversation: Conversation;
  // As it was when the process started.
  session: ChatSession;
  // An agent that goes on with that session of its own; with null, a new
  // one. With the model and effort the person chose.
  agent: (resume: string | null, choice: AgentChoice) => ChatAgent;
  resume: string | null;
  // Which agent it is and the folder it reads: the session is only resumed with the same two.
  place: { agent: string; checkout: string };
  ops: {
    // The messages' attachments, where the agent reads them.
    hand(messages: ChatMessage[]): Promise<Map<string, string>>;
    // The code up to date: whether it moved.
    refresh(): Promise<boolean>;
  };
  // The text before the first message of a context.
  intro: () => Promise<string>;
  // Why it can't run a turn now (no quota), with when it goes on; null when it can.
  quotaWait: () => Promise<string | null>;
  // What the person chose by now: another model or effort starts the agent again before the next turn.
  choice?: () => Promise<AgentChoice>;
  // What the agent may ask for with `ronin-act` (#1081): set at the start of
  // each turn, and how the cards ended since `since`, for its text.
  actions?: { asking(asked: ChatAsked | null): void; news(since: string): Promise<string[]> };
  // Whether its work is blocked now (#1085), as each turn says it; null when it isn't.
  blocked?: () => Promise<string | null>;
  // What was said in its issue's spec while it goes on (#1121), since `since` (all, with null); null when nothing.
  spec?: (since: string | null) => Promise<string | null>;
  // In a spec's chat (#1209): the page the person writes from and what may be
  // done there, and what was said in its other parts since `since`.
  page?: () => Promise<string | null>;
  parts?: (since: string | null) => Promise<string | null>;
  // The branch's workshop for the turns in Cambiar; none without an open branch.
  change?: ChangeOps;
}

export type TurnOutcome = 'nothing' | 'answered' | 'failed' | 'quota';

// What the turn answers, as the session's actions take it: the last
// message, by its person, with what the page offered them then.
export function askedOf(taken: ChatMessage[], login: string, change = false): ChatAsked | null {
  const last = [...taken].reverse().find((m) => m.kind === 'person');

  return last ? { messageN: last.n, by: last.author ?? login, offered: last.offered ?? [], ...(change ? { change } : {}) } : null;
}
