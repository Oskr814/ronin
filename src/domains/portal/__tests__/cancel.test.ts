import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createRequest, getRequest, updateRequest, type PortalRequest, type RequestStatus } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
useTestDb([
  'portal_requests',
  'portal_users',
  'meetings',
  'deploys',
  'portal_updates',
  'dashboard_sessions',
  'quotas',
  'repo_state',
  'locks',
  'lock_waits',
  'runs',
  'settings_log',
]);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// A request's GitHub issue from before #838, through the issues contract:
// the fake tracker, one work per issue number.
let issues = new FakeIssues();
const legacy = new Map<number, ExternalRef>();
vi.mock('../tracker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tracker.js')>()),
  legacyIssue: async (_repo: string, number: number) => {
    if (!legacy.has(number)) legacy.set(number, issues.world.createWork({ title: `#${number}` }));

    return { issues, ref: legacy.get(number)! };
  },
}));

const { cancelRequest, CANCELLED_REPLY, TAKEN } = await import('../cancel.js');

const entries = async () => [{ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo' }];

async function request(over: Partial<PortalRequest> = {}): Promise<number> {
  const r = await createRequest({ userId: 'u1', repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Hola', images: [] });
  await updateRequest(r.number, (x) => {
    Object.assign(x, over);
  });
  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  issues = new FakeIssues();
  legacy.clear();
});

// What was written on that issue, and whether it's closed and why.
async function legacyState(number: number): Promise<{ comments: string[]; status: string; reason: string | null } | null> {
  const ref = legacy.get(number);
  if (!ref) return null;

  const work = await issues.get(ref);

  return { comments: issues.world.comments(ref).map((c) => c.body), status: work.status, reason: work.closedReason };
}

describe('cancelling a portal request', () => {
  it('works while nobody took it, and says so in the conversation', async () => {
    for (const status of ['thinking', 'asking', 'answered', 'interviewing', 'confirming', 'minor', 'proposed', 'awaiting-dev', 'big'] as RequestStatus[]) {
      const n = await request({ status, worker: { pid: 1, since: '' } });
      const cancelled = await cancelRequest(n, entries);
      expect(cancelled.status, status).toBe('cancelled');
      expect(cancelled.worker).toBeUndefined();
      expect(cancelled.messages.at(-1)?.text).toBe(CANCELLED_REPLY);
    }
    expect(legacy.size).toBe(0);
  });

  it('not once approved (its issue is ronin’s) or finished', async () => {
    for (const status of ['approved', 'done', 'resolved', 'declined', 'cancelled'] as RequestStatus[]) {
      const n = await request({ status });
      await expect(cancelRequest(n, entries), status).rejects.toThrow('ya no se puede cancelar');
      expect((await getRequest(n))?.status).toBe(status);
    }
  });

  it("closes the team's issue as not planned while it's unassigned, and refuses once someone took it", async () => {
    const free = await request({ status: 'big', issue: { number: 61, url: 'u' } });
    const taken = await request({ status: 'big', issue: { number: 62, url: 'u' } });
    legacy.set(62, issues.world.createWork({ title: '#62', assignee: { id: '7', login: 'dev-ejemplo' } }));

    await cancelRequest(free, entries);
    await expect(cancelRequest(taken, entries)).rejects.toThrow(TAKEN);

    await vi.waitFor(async () => expect((await legacyState(61))?.status).toBe('closed'));
    expect(await legacyState(61)).toEqual({
      comments: [expect.stringContaining(`La persona canceló el pedido P-${free} desde el portal de pedidos.`)],
      status: 'closed',
      reason: 'not_planned',
    });
    expect((await getRequest(free))?.status).toBe('cancelled');
    expect(await legacyState(62)).toMatchObject({ comments: [], status: 'open' });
    expect((await getRequest(taken))?.status).toBe('big');
  });

  it('answers before the issue is closed, and a failed close leaves it cancelled (#411)', async () => {
    const close = vi.spyOn(issues, 'close').mockImplementationOnce(() => new Promise(() => {}));
    const n = await request({ status: 'big', issue: { number: 63, url: 'u' } });
    expect((await cancelRequest(n, entries)).status).toBe('cancelled');

    close.mockRejectedValueOnce(new Error('GitHub caído'));
    const m = await request({ status: 'big', issue: { number: 64, url: 'u' } });
    expect((await cancelRequest(m, entries)).status).toBe('cancelled');
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect((await getRequest(m))?.status).toBe('cancelled');
    expect((await legacyState(64))?.status).toBe('open');
  });

  it('signs what it writes on that issue in a personal install', async () => {
    issues = new FakeIssues({ actor: { profile: 'personal', identity: { id: '9', login: 'dev-ejemplo' } } });
    const n = await request({ status: 'big', issue: { number: 65, url: 'u' } });

    await cancelRequest(n, entries);

    await vi.waitFor(async () => expect((await legacyState(65))?.status).toBe('closed'));
    expect((await legacyState(65))?.comments[0]).toMatch(/---\n🤖 ronin, a pedido de @dev-ejemplo$/);
  });
});
