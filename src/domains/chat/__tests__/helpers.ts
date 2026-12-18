import type { Db } from '@platform/db/db.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import { ChatConversation, type AgentChoice, type ChatAgent, type ChatInit } from '../conversation.js';
import { addMessage, ensureSession, openConversation } from '../store.js';
import type { Conversation } from '../types.js';

// What the chat's tests share: a conversation of its own for each one, and
// an agent that does what its script says.

export const REPO = 'northwind/shoppingcart';

export const answered = (reply: string, more: Partial<TurnResult> = {}): TurnResult => ({
  ok: true,
  reply,
  costUsd: 0.1,
  durationMs: 500,
  interrupted: false,
  ...more,
});

export type Turn = (c: { hooks: TurnHooks; onStep: (line: string) => void; onEdit?: (path: string) => void }) => Promise<TurnResult>;

// An agent whose process stays up, with a new session of its own unless it resumes one.
export class FakeAgent implements ChatAgent {
  sessionId: string | null;
  starting = true;
  asked: string[] = [];
  told: string[] = [];
  followed = 0;
  interrupted = false;
  stopped = false;
  // The model and effort it was started with.
  choice: AgentChoice = { model: null, effort: null };
  compacted = 0;
  // Its session goes on with a summary; a test takes it away for an agent that can't.
  compact?: () => Promise<TurnResult> = async () => {
    this.compacted++;
    this.sessionId ??= this.own;

    return answered('');
  };
  private busy = false;

  constructor(
    readonly resume: string | null,
    private readonly turns: Turn[],
    private readonly own = 'session-1',
  ) {
    this.sessionId = resume;
  }

  ask(text: string, onStep: (line: string) => void, hooks: TurnHooks = {}, onEdit?: (path: string) => void): Promise<TurnResult> {
    this.asked.push(text);

    return this.run(onStep, hooks, onEdit);
  }

  tell(text: string): boolean {
    if (this.busy) this.told.push(text);

    return this.busy;
  }

  follow(onStep: (line: string) => void, hooks: TurnHooks = {}): Promise<TurnResult> {
    this.followed++;

    return this.run(onStep, hooks);
  }

  interrupt(): void {
    this.interrupted = true;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.starting = true;
  }

  private async run(onStep: (line: string) => void, hooks: TurnHooks, onEdit?: (path: string) => void): Promise<TurnResult> {
    this.busy = true;
    try {
      const result = await (this.turns.shift() ?? (async () => answered('Listo.')))({ hooks, onStep, onEdit });
      if (result.ok) this.sessionId ??= this.own;

      return result;
    } finally {
      this.busy = false;
      this.starting = false;
    }
  }
}

let last = 100;

// An item's conversation nobody wrote in yet.
export const newConversation = (db: Db): Promise<Conversation> => openConversation(db, REPO, { item: `${REPO}#${++last}`, kind: 'issue', related: [] });

export const says = async (db: Db, conversation: Conversation, author: string, text: string, mode: 'ask' | 'change' = 'ask'): Promise<number> =>
  (await addMessage(db, conversation, { kind: 'person', author, text, status: 'queued', mode })).n;

// A person's session as its process has it. `agents`: each one it makes, with
// the turns of its script.
export async function serving(db: Db, conversation: Conversation, login: string, turns: Turn[] | Turn[][] = [], over: Partial<ChatInit> = {}) {
  const scripts = (Array.isArray(turns[0]) ? turns : [turns]) as Turn[][];
  const agents: FakeAgent[] = [];
  const chat = new ChatConversation({
    db,
    conversation,
    session: await ensureSession(db, conversation.id, login),
    agent: (resume, choice) => {
      const agent = new FakeAgent(resume, scripts[agents.length] ?? [], `session-${agents.length + 1}`);
      agent.choice = choice;
      agents.push(agent);

      return agent;
    },
    resume: null,
    place: { agent: 'claude', checkout: '/trabajo/rama' },
    ops: { hand: async () => new Map(), refresh: async () => false },
    intro: async () => 'INTRO',
    quotaWait: async () => null,
    ...over,
  });

  return { chat, agents };
}
