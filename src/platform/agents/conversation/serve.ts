import { eventHub } from '@platform/events/bus.js';

// The turns of a conversation (#841), one after another, while something
// is queued: its process ends when nothing is left, and the next message
// starts another. While a turn runs, it watches whether the conversation
// was closed from outside (the bus, and a slow poll for a notice it
// missed), and the process being told to stop: either way the turn is cut.

export type ServeEnd = 'done' | 'closed' | 'quota' | 'signal';

export interface Served {
  // One turn: 'nothing' when nothing is queued, 'quota' when it has to wait.
  turn(): Promise<string>;
  // Whether it was closed from outside.
  closed(): Promise<boolean>;
  // Whether a turn is under way.
  busy(): boolean;
  // The turn under way is cut: stopped, or the process is going.
  cut(why: 'stopped' | 'signal'): Promise<void>;
  // The bus's notices about this conversation.
  hears(event: { type: string } & Record<string, unknown>): boolean;
}

const POLL_MS = 15_000;

export async function serveTurns(s: Served, opts: { pollMs?: number } = {}): Promise<ServeEnd> {
  let ending: ServeEnd | null = null;
  const end = (why: 'closed' | 'signal') => {
    if (ending) return;
    ending = why;
    if (s.busy()) void s.cut(why === 'closed' ? 'stopped' : 'signal').catch(() => {});
  };
  const check = () =>
    void s
      .closed()
      .then((closed) => {
        if (closed) end('closed');
      })
      .catch(() => {});
  const unsubscribe = eventHub()?.subscribe((event) => {
    if (s.busy() && s.hears(event as { type: string } & Record<string, unknown>)) check();
  });
  const poll = setInterval(() => {
    if (s.busy()) check();
  }, opts.pollMs ?? POLL_MS);
  const signal = () => end('signal');
  process.once('SIGTERM', signal);
  process.once('SIGINT', signal);

  try {
    while (!ending) {
      if (await s.closed()) return 'closed';

      const outcome = await s.turn();
      if (outcome === 'quota') return 'quota';
      if (outcome === 'nothing') return 'done';
    }

    return ending;
  } finally {
    unsubscribe?.();
    clearInterval(poll);
    process.off('SIGTERM', signal);
    process.off('SIGINT', signal);
  }
}
