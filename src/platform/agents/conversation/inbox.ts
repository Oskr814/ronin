// The messages people write while ronin answers (#931), in any
// conversation: each one queued goes to the answer under way, if it's
// listening, and once the answer ends this says which ones it read. What
// it didn't read, the conversation answers next.

// Where a conversation keeps its queue of messages.
export interface MessageStore<M extends { n: number }> {
  // Every one queued, taken, in order.
  take(): Promise<M[]>;
  mark(n: number, status: 'told' | 'taken'): Promise<void>;
  // Back to the queue, for the next turn.
  requeue(numbers: number[]): Promise<void>;
}

export interface InboxInit<M extends { n: number }> {
  store: MessageStore<M>;
  // The message as the agent reads it.
  write(m: M): Promise<string>;
  // To the turn under way: false when the agent can't take it now.
  tell(text: string): boolean;
  failed(error: unknown): void;
}

export class Inbox<M extends { n: number }> {
  private listening = false;
  // What was told to the answer under way, and whether it reached it.
  private told: Array<{ m: M; heard: boolean }> = [];
  private passing: Promise<void> = Promise.resolve();

  constructor(private readonly init: InboxInit<M>) {}

  // Whether an answer that takes messages is under way.
  listen(on: boolean): void {
    this.listening = on;
  }

  // Something was queued: it goes to the answer under way, one at a time.
  relay(): Promise<void> {
    this.passing = this.passing.then(() => this.pass()).catch((error: unknown) => this.init.failed(error));

    return this.passing;
  }

  // What was told so far reached the agent: those messages are read.
  heard(): void {
    for (const t of this.told.filter((x) => !x.heard)) {
      t.heard = true;
      void this.init.store.mark(t.m.n, 'taken').catch(() => {});
    }
  }

  // The answer ended: what it read of what it was told, and what it didn't.
  // `unheard`: whether the agent says it left something unread.
  async close(unheard: boolean): Promise<{ read: M[]; unread: M[] }> {
    await this.passing;
    const told = this.told.splice(0);

    return {
      read: told.filter((t) => t.heard || !unheard).map((t) => t.m),
      unread: unheard ? told.filter((t) => !t.heard).map((t) => t.m) : [],
    };
  }

  private async pass(): Promise<void> {
    const { store } = this.init;
    if (!this.listening) return;

    for (const m of await store.take()) {
      const text = await this.init.write(m);
      if (this.listening && this.init.tell(text)) {
        this.told.push({ m, heard: false });
        await store.mark(m.n, 'told');
      } else await store.requeue([m.n]);
    }
  }
}
