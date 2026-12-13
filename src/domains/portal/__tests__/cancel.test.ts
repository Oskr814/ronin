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
const closeIssueNotPlanned = vi.fn(async (_n: number, _c: string) => true);
vi.mock('@platform/github/github.js', () => ({
  closeIssueNotPlanned: (n: number, c: string) => closeIssueNotPlanned(n, c),
}));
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
  closeIssueNotPlanned.mockClear();
});

describe('cancelling a portal request', () => {
  it('works while nobody took it, and says so in the conversation', async () => {
    for (const status of ['thinking', 'asking', 'answered', 'interviewing', 'confirming', 'minor', 'proposed', 'awaiting-dev', 'big'] as RequestStatus[]) {
      const n = await request({ status, worker: { pid: 1, since: '' } });
      const cancelled = await cancelRequest(n, entries);
      expect(cancelled.status, status).toBe('cancelled');
      expect(cancelled.worker).toBeUndefined();
      expect(cancelled.messages.at(-1)?.text).toBe(CANCELLED_REPLY);
    }
    expect(closeIssueNotPlanned).not.toHaveBeenCalled();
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
    await cancelRequest(free, entries);
    await vi.waitFor(() => expect(closeIssueNotPlanned).toHaveBeenCalledWith(61, `La persona canceló el pedido P-${free} desde el portal de pedidos.`));
    expect((await getRequest(free))?.status).toBe('cancelled');

    closeIssueNotPlanned.mockClear();
    const taken = await request({ status: 'big', issue: { number: 62, url: 'u' } });
    legacy.set(62, issues.world.createWork({ title: '#62', assignee: { id: '7', login: 'dev-ejemplo' } }));
    await expect(cancelRequest(taken, entries)).rejects.toThrow(TAKEN);
    expect(closeIssueNotPlanned).not.toHaveBeenCalled();
    expect((await getRequest(taken))?.status).toBe('big');
  });

  it('answers before the issue is closed, and a failed close leaves it cancelled (#411)', async () => {
    closeIssueNotPlanned.mockImplementationOnce(() => new Promise(() => {}));
    const n = await request({ status: 'big', issue: { number: 63, url: 'u' } });
    expect((await cancelRequest(n, entries)).status).toBe('cancelled');

    closeIssueNotPlanned.mockRejectedValueOnce(new Error('GitHub caído'));
    const m = await request({ status: 'big', issue: { number: 64, url: 'u' } });
    expect((await cancelRequest(m, entries)).status).toBe('cancelled');
    await vi.waitFor(() => expect(closeIssueNotPlanned).toHaveBeenCalledWith(64, expect.any(String)));
    expect((await getRequest(m))?.status).toBe('cancelled');
  });
});
