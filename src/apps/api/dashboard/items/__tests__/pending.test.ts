import { describe, expect, it, vi } from 'vitest';
import { withPending } from '../pending.js';

// Writing with the person's pending review as the dashboard keeps it (#504).
describe('withPending', () => {
  const KEPT = { id: 'PRR_1', threads: [] };
  const NOW = { id: 'PRR_2', threads: [] };

  it('writes with the one kept, without asking GitHub', async () => {
    const read = vi.fn();

    const done = await withPending(KEPT, read, async (pending, wrote) => wrote(Promise.resolve(pending?.id)));

    expect(done).toBe('PRR_1');
    expect(read).not.toHaveBeenCalled();
  });

  it('reads it first when the dashboard has none kept', async () => {
    const read = vi.fn(async () => NOW);

    const done = await withPending(undefined, read, async (pending) => pending?.id);

    expect(done).toBe('PRR_2');
  });

  it('reads it again and writes once more when GitHub says no before anything was written, and it changed', async () => {
    const read = vi.fn(async () => NOW);
    const use = vi.fn(async (pending: { id: string } | null) => {
      if (pending?.id === 'PRR_1') throw new Error('Could not resolve to a node');
      return pending?.id;
    });

    const done = await withPending(KEPT, read, use);

    expect(done).toBe('PRR_2');
    expect(use).toHaveBeenCalledTimes(2);
  });

  it('gives up when the one GitHub has is the same: the refusal was about something else', async () => {
    const use = vi.fn(async () => {
      throw new Error('502');
    });

    const run = withPending(KEPT, async () => KEPT, use);

    await expect(run).rejects.toThrow('502');
    expect(use).toHaveBeenCalledTimes(1);
  });

  it("doesn't write again once something was written: it would go twice", async () => {
    const read = vi.fn(async () => NOW);
    const use = vi.fn(async (_pending: unknown, wrote: <R>(write: Promise<R>) => Promise<R>) => {
      await wrote(Promise.resolve('el motivo'));
      throw new Error('no se pudo cerrar');
    });

    const run = withPending(KEPT, read, use);

    await expect(run).rejects.toThrow('no se pudo cerrar');
    expect(read).not.toHaveBeenCalled();
    expect(use).toHaveBeenCalledTimes(1);
  });
});
