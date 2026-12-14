import { describe, expect, it, vi } from 'vitest';

import { FakeHost } from './fake-host.js';

// The repo's code host: the fake integration (#970).
let host: FakeHost;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => host.repoCode() }));

import { withActiveRepo } from '@platform/agents/repo-context.js';
import { listMergedPrs, listReleases } from '../code-host.js';

const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo({ productRepo: 'acme/app', productRepoPath: '/tmp/acme-app' }, fn);

describe('listReleases', () => {
  it('reads the last 30, the newest first, each with its address', async () => {
    host = new FakeHost();
    for (let i = 1; i <= 31; i++) await host.release(`v1.0.${i}`, new Date(Date.UTC(2026, 9, i)).toISOString());

    const releases = await inRepo(() => listReleases());

    expect(releases).toHaveLength(30);
    expect(releases[0]).toMatchObject({ tag: 'v1.0.31', url: host.published().get('v1.0.31')?.url });
    expect(releases.at(-1)?.tag).toBe('v1.0.2');
  });
});

describe('listMergedPrs', () => {
  it('names each merged change by its number', async () => {
    host = new FakeHost();
    await host.merged(12, 'feat: algo', 'abc123');

    const merged = await inRepo(() => listMergedPrs('main'));

    expect(merged).toEqual([{ number: 12, title: 'feat: algo', mergeCommit: 'abc123' }]);
  });
});
