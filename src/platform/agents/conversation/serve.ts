import { eventHub } from '@platform/events/bus.js';

// The turns of a conversation (#841), one after another, while something
// is queued: its process ends when nothing is left, and the next message
// starts another. While a turn runs, it watches whether the conversation
// was closed from outside (the bus, and a slow poll for a notice it
// missed), and the process being told to stop: either way the turn is cut.
//
// With `lingerMs` (#931), it waits that long for the next message before
// it ends, so the agent's process that stays up takes it at once. While a
// turn runs, each notice of the conversation goes to `relay`: a message
// for the turn under way, or a request to stop it.

export type ServeEnd = 'done' | 'closed' | 'quota' | 'signal';

type Event = { type: string } & Record<string, unknown>;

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
  hears(event: Event): boolean;
  // A notice heard while a turn runs (#931).
  relay?(event: Event): Promise<void>;
}

const POLL_MS = 15_000;

export async function serveTurns(s: Served, opts: { pollMs?: number; lingerMs?: number } = {}): Promise<ServeEnd> {
  const pollMs = opts.pollMs ?? POLL_MS;
  let ending: ServeEnd | null = null;
  // What wakes the wait for the next message: a notice, or the end.
  let wake: (() => void) | null = null;
  const end = (why: 'closed' | 'signal') => {
    if (ending) return;
    ending = why;
    if (s.busy()) void s.cut(why === 'closed' ? 'stopped' : 'signal').catch(() => {});
    wake?.();
  };
  const check = () =>
    void s
      .closed()
      .then((closed) => {
        if (closed) end('closed');
      })
      .catch(() => {});
  const unsubscribe = eventHub()?.subscribe((event) => {
    const e = event as Event;
    if (!s.hears(e)) return;
    if (!s.busy()) return wake?.();
    check();
    void s.relay?.(e).catch(() => {});
  });
  const poll = setInterval(() => {
    if (s.busy()) check();
  }, pollMs);
  const signal = () => end('signal');
  process.once('SIGTERM', signal);
  process.once('SIGINT', signal);

  try {
    while (!ending) {
      if (await s.closed()) return 'closed';

      const outcome = await s.turn();
      if (outcome === 'quota') return 'quota';
      if (outcome !== 'nothing') continue;
      if (!opts.lingerMs) return 'done';
      const next = await waited(opts.lingerMs);
      if (next === 'quota' || next === 'closed') return next;
      if (next === 'nothing') return ending ?? 'done';
    }

    return ending;
  } finally {
    unsubscribe?.();
    clearInterval(poll);
    process.off('SIGTERM', signal);
    process.off('SIGINT', signal);
  }

  // Until a notice, the end or `ms`, looking again every poll for a notice
  // it missed: what the turn it took found, 'closed', or 'nothing'.
  async function waited(ms: number): Promise<string> {
    const until = Date.now() + ms;
    while (!ending && Date.now() < until) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(pollMs, until - Date.now()));
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      wake = null;
      if (ending) return 'nothing';
      if (await s.closed()) return 'closed';
      const outcome = await s.turn();
      if (outcome !== 'nothing') return outcome;
    }

    return 'nothing';
  }
}
