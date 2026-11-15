import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const { drainOnSignals } = await import('./stop.js');

// #503: in personal mode the server runs the queue, and stopping it cut the agents off.
describe('drainOnSignals', () => {
  it('stops taking jobs, waits for what is running, and only then goes, once', async () => {
    const order: string[] = [];
    const handlers = new Map<string, (signal: NodeJS.Signals) => void>();
    let finish = () => {};
    const onSignal = drainOnSignals('ronin', () => void order.push('stop'), {
      wait: () => new Promise<void>((resolve) => (finish = () => (order.push('drained'), resolve()))),
      exit: (code) => order.push(`exit ${code}`),
      on: (signal, handler) => handlers.set(signal, handler),
    });

    const first = onSignal('SIGTERM');
    await Promise.resolve();
    const before = [...order];
    void onSignal('SIGINT');
    finish();
    await first;

    expect([...handlers.keys()]).toEqual(['SIGTERM', 'SIGINT']);
    expect(before).toEqual(['stop']);
    expect(order).toEqual(['stop', 'drained', 'exit 0']);
  });
});
