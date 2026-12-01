import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'Acme/App', productRepoPath: '/nope', concurrency: 1 }] }));
const slots: Array<{ kind: string; priority: number | undefined }> = [];
vi.mock('@platform/locks/locks.js', () => ({
  withSlots: async (kind: string, _limit: number, _caps: unknown, fn: () => Promise<unknown>, _label: string, priority?: number) => {
    slots.push({ kind, priority });
    return fn();
  },
}));
const { CI_PRIORITY, watchCiTurns } = await import('../turns.js');

let dir: string;
let stop: () => void;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ci-turns-'));
  slots.length = 0;
});
afterEach(async () => {
  stop?.();
  await rm(dir, { recursive: true, force: true });
});

const want = (id: string, repo: string) => writeFile(join(dir, `${id}.want`), JSON.stringify({ repo, job: 'test' }));
const has = (file: string) => existsSync(join(dir, file));

describe('the turns of the CI jobs ronin runs (#474)', () => {
  it('gives a job of a repo it knows one of its slots, at the lowest priority, until the job ends', async () => {
    await want('r-1', 'acme/app');
    stop = watchCiTurns(dir);
    await vi.waitFor(() => expect(has('r-1.go')).toBe(true));
    expect(has('r-1.seen')).toBe(true);
    expect(slots).toEqual([{ kind: 'ci', priority: CI_PRIORITY }]);
    await writeFile(join(dir, 'r-1.done'), '');
    await vi.waitFor(() => expect(['want', 'seen', 'go', 'done'].some((ext) => has(`r-1.${ext}`))).toBe(false), { timeout: 10_000 });
  }, 20_000);

  it('lets a job of a repo it does not know go ahead without a slot, and forgets it once it ends', async () => {
    await want('r-2', 'otra/cosa');
    stop = watchCiTurns(dir);
    await vi.waitFor(() => expect(has('r-2.go')).toBe(true));
    expect(slots).toEqual([]);
    // Its .go stays until the job is done: the hook may not have seen it yet.
    await new Promise((r) => setTimeout(r, 3500));
    expect(has('r-2.go')).toBe(true);
    await writeFile(join(dir, 'r-2.done'), '');
    await vi.waitFor(() => expect(has('r-2.want')).toBe(false), { timeout: 10_000 });
  }, 20_000);
});
