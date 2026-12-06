import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The session that presented a PR stays while someone presented it lately (#841). Invented data.
const base = mkdtempSync(join(tmpdir(), 'ronin-present-sessions-'));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/web' }] }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'acme/web', productRepoPath: '/repo', worktreeBasePath: base }),
  withActiveRepo: (_e: unknown, fn: () => unknown) => fn(),
}));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const presentedSince = vi.fn(async (_db: unknown, _repo: string, _since: Date) => new Set([12]));
vi.mock('../store.js', () => ({ presentedSince: (...a: [unknown, string, Date]) => presentedSince(...a) }));

const { sweepPresentationSessions } = await import('../sessions.js');

describe("a presentation's session", () => {
  it('stays while its PR was presented in the last 14 days, and goes after', async () => {
    for (const n of [12, 13]) mkdirSync(join(base, `present-pr-${n}.agent`, 'claude'), { recursive: true });
    mkdirSync(join(base, 'present-pr-13'));
    const now = new Date('2026-12-20T00:00:00Z');

    await sweepPresentationSessions(now);

    expect(readdirSync(base).sort()).toEqual(['present-pr-12.agent', 'present-pr-13']);
    expect(presentedSince).toHaveBeenCalledWith({}, 'acme/web', new Date('2026-12-06T00:00:00Z'));
  });
});
