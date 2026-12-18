import type { Db } from '@platform/db/db.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import type { ChatAsked } from './actions/session.js';
import type { ChatMessage, ChatSession, Conversation } from './types.js';

// What a person's session of ronin (conversation.ts) is made with: its
// agent, and what its process gives it.

export interface ChatAgent {
  readonly sessionId: string | null;
  // Whether the next turn starts the agent's process: then it's told the key again.
  readonly starting: boolean;
  ask(text: string, onStep: (line: string) => void, hooks?: TurnHooks): Promise<TurnResult>;
  tell(text: string): boolean;
  follow(onStep: (line: string) => void, hooks?: TurnHooks): Promise<TurnResult>;
  // Its session goes on with a summary of what came before; not every agent can.
  compact?(): Promise<TurnResult>;
  interrupt(): void;
  stop(): Promise<void>;
}

// Null: the workspace's.
export type AgentChoice = Pick<ChatSession, 'model' | 'effort'>;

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
}

export type TurnOutcome = 'nothing' | 'answered' | 'failed' | 'quota';

// What the turn answers, as the session's actions take it: the last
// message, by its person, with what the page offered them then.
export function askedOf(taken: ChatMessage[], login: string): ChatAsked | null {
  const last = [...taken].reverse().find((m) => m.kind === 'person');

  return last ? { messageN: last.n, by: last.author ?? login, offered: last.offered ?? [] } : null;
}
