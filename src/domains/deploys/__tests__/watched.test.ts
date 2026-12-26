import { describe, expect, it } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import { addDeploy } from '../store.js';
import type { DeployRecord } from '../types.js';
import { followedDeploys, FOUND_WITHIN_MS, hasUnrecorded, RERUN_WINDOW_MS } from '../watched.js';

const db = useTestDb(['deploys']);

const AT = '2026-12-22T12:00:00.000Z';
const T0 = Date.parse(AT);
const REPO = 'contoso/contoso';
const deploy = (tag: string, over: Partial<DeployRecord> = {}): DeployRecord => ({
  repo: REPO,
  tag,
  prerelease: false,
  mode: 'all',
  base: null,
  sha: 'abc',
  url: `https://github.com/${REPO}/releases/tag/${tag}`,
  changes: [],
  pedidos: [],
  by: 'persona',
  at: AT,
  state: 'running',
  ...over,
});

describe('what of the deploys may still change (#1476)', () => {
  it('follows the ones that go, and the failed ones while they can run again', async () => {
    await addDeploy(deploy('v1.0.0', { state: 'failed', endedAt: new Date(T0 - RERUN_WINDOW_MS - 1).toISOString() }));
    await addDeploy(deploy('v1.1.0', { state: 'failed', endedAt: AT }));
    await addDeploy(deploy('v1.2.0', { state: 'deployed', endedAt: AT }));
    await addDeploy(deploy('v1.3.0'));

    const followed = await followedDeploys(db(), T0);

    expect(followed.map((d) => [d.tag, d.state]).sort()).toEqual([
      ['v1.1.0', 'failed'],
      ['v1.3.0', 'running'],
    ]);
  });

  it('knows a release made outside ronin from the ones it has, the older ones and the ones long gone', async () => {
    await addDeploy(deploy('v1.0.0'));
    const release = (tag: string, at: number) => [{ tag, publishedAt: new Date(at) }];

    const answers = await Promise.all([
      hasUnrecorded(REPO, release('v1.0.0', T0), T0 + 1000),
      hasUnrecorded(REPO, release('v0.9.0', T0 - 1000), T0 + 1000),
      hasUnrecorded(REPO, release('v1.1.0', T0 + 1000), T0 + 1001 + FOUND_WITHIN_MS),
      hasUnrecorded(REPO, release('v1.1.0', T0 + 1000), T0 + 2000),
    ]);

    expect(answers).toEqual([false, false, false, true]);
  });
});
