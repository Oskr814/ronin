import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const crashedServices = vi.fn();
const startService = vi.fn(async () => {});
vi.mock('@domains/runtime/app.js', () => ({ crashedServices, startService }));
const patchPreview = vi.fn();
vi.mock('../preview/state.js', () => ({ patchPreview }));

const { watchServices } = await import('../preview/watch.js');

const api = { service: 'api', exitCode: 1, oom: true };
const now = new Date('2026-12-22T10:00:00Z');
const at = now.toISOString();

beforeEach(() => vi.clearAllMocks());

describe('watchServices', () => {
  it('starts again a service that went down', async () => {
    crashedServices.mockResolvedValue([api]);

    await watchServices({ prNumber: 7, dir: '/w' }, now);

    expect(startService).toHaveBeenCalledWith('/w', 'api');
    expect(patchPreview).toHaveBeenCalledWith(7, { crashed: [{ ...api, at, again: false }] }, []);
  });

  it('leaves it down the second time, and says so once', async () => {
    crashedServices.mockResolvedValue([api]);

    await watchServices({ prNumber: 7, dir: '/w', crashed: [{ ...api, at, again: false }] }, now);
    await watchServices({ prNumber: 7, dir: '/w', crashed: [{ ...api, at, again: true }] }, now);

    expect(startService).not.toHaveBeenCalled();
    expect(patchPreview).toHaveBeenCalledTimes(1);
    expect(patchPreview).toHaveBeenCalledWith(7, { crashed: [{ ...api, at, again: true }] }, []);
  });

  it('forgets one it had left down once it is up again', async () => {
    const web = { service: 'web', exitCode: 1, oom: false, at, again: false };
    crashedServices.mockResolvedValue([]);

    await watchServices({ prNumber: 7, dir: '/w', crashed: [{ ...api, at, again: true }] }, now);
    await watchServices({ prNumber: 7, dir: '/w', crashed: [{ ...api, at, again: true }, web] }, now);

    expect(patchPreview.mock.calls).toEqual([
      [7, {}, ['crashed']],
      [7, { crashed: [web] }, []],
    ]);
  });

  it('changes nothing while all are up', async () => {
    crashedServices.mockResolvedValue([]);

    await watchServices({ prNumber: 7, dir: '/w' }, now);

    expect(patchPreview).not.toHaveBeenCalled();
  });
});
