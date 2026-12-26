import { describe, expect, it, vi } from 'vitest';
import { MAX_TRIES, TRY_WINDOW_MS, manifestTries, type TriedManifest } from '../preview/try-up.js';

// The agent tries its manifest while it works (#1442). Invented data.
const works: TriedManifest = { problem: null };

const tries = (opts: Partial<Parameters<typeof manifestTries>[0]> = {}) =>
  manifestTries({ read: async () => '{}', validate: () => {}, tryUp: async () => works, cut: async () => {}, ...opts });

// A try that ends when the test says so.
function held() {
  let end!: (tried: TriedManifest) => void;
  const result = new Promise<TriedManifest>((resolve) => (end = resolve));

  return { tryUp: vi.fn(() => result), end };
}

describe('manifestTries', () => {
  it('tells how each manifest did: a failed step, an app that does not work, one that does', async () => {
    const answers: TriedManifest[] = [{ failed: 'falta un módulo', logs: '==> up.log <==' }, { problem: 'El login no entra' }, works];
    const { up } = tries({ tryUp: async () => answers.shift()! });

    const told = [await up(), await up(), await up()];

    expect(told).toEqual([
      { status: 'failed', error: 'falta un módulo', logs: '==> up.log <==' },
      { status: 'up-with-problems', problems: 'El login no entra' },
      { status: 'up' },
    ]);
  });

  it('says it is still coming up, and the next call waits for the same try', async () => {
    const { tryUp, end } = held();
    const { up } = tries({ tryUp, waitMs: 5 });

    const first = await up();
    end(works);
    const second = await up();

    expect(first).toEqual({ status: 'running' });
    expect(second).toEqual({ status: 'up' });
    expect(tryUp).toHaveBeenCalledTimes(1);
  });

  it('makes one try of two calls at once', async () => {
    const tryUp = vi.fn(async () => works);
    const { up } = tries({ tryUp });

    await Promise.all([up(), up()]);

    expect(tryUp).toHaveBeenCalledTimes(1);
  });

  it('brings nothing up from a manifest that is missing or not valid', async () => {
    const tryUp = vi.fn(async () => works);
    const missing = tries({ tryUp, read: async () => null });
    const invalid = tries({
      tryUp,
      validate: () => {
        throw new Error('falta "steps"');
      },
    });

    await expect(missing.up()).rejects.toThrow('no hay un ronin.app.json');
    await expect(invalid.up()).rejects.toThrow('falta "steps"');
    expect(tryUp).not.toHaveBeenCalled();
  });

  it('stops trying after so many, or so long', async () => {
    let now = 0;
    const many = tries();
    const long = tries({ now: () => now });
    for (let i = 0; i < MAX_TRIES; i++) await many.up();
    now = TRY_WINDOW_MS + 1;

    await expect(many.up()).rejects.toThrow('ya no quedan pruebas');
    await expect(long.up()).rejects.toThrow('ya no quedan pruebas');
  });

  it('cuts the try still on when the run ends, and waits for it; one that ended is left alone', async () => {
    const { tryUp, end } = held();
    const cut = vi.fn(async () => end({ failed: 'cortado', logs: '' }));
    const going = tries({ tryUp, cut, waitMs: 5 });
    const done = tries({ cut });
    await going.up();
    await done.up();

    await Promise.all([going.close(), done.close()]);

    expect(cut).toHaveBeenCalledTimes(1);
  });
});
