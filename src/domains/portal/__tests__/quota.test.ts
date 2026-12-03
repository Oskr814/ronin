import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { AgentQuotaError } from '@platform/agents/errors.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { createRequest, getRequest, updateRequest } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async () => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...(args as [])) }));

const { quotaReply, waitForQuota } = await import('../quota.js');

// #508: a request read without quota waits where it was, and the person
// hears when it resumes instead of "write again in a few minutes".
beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  sendMail.mockClear();
});

describe('a portal request without Claude quota', () => {
  it('keeps thinking, without its worker, and says once when it resumes', async () => {
    const user = await createUser({ email: 'persona@example.com', name: 'Persona', grants: [], createdBy: 'ana-dev' });
    await setMailPrefs(user.id, { answer: true, updates: true });
    const { number: n } = await createRequest({ userId: user.id, repo: 'acme/tienda', app: 'tienda', text: 'Un botón para repetir el pedido', images: [] });
    await updateRequest(n, (r) => {
      r.status = 'thinking';
      r.worker = { pid: 1, since: '2026-10-16T01:00:00Z' };
    });
    const error = new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });
    const inRepo = () => withActiveRepo({ productRepo: 'acme/tienda', productRepoPath: '/nope' }, () => waitForQuota(n, error));

    await inRepo();
    await inRepo();

    const r = (await getRequest(n))!;
    expect(r.status).toBe('thinking');
    expect(r.worker).toBeUndefined();
    expect(r.messages.filter((m) => m.text === quotaReply(error))).toHaveLength(1);
    expect(quotaReply(error)).not.toContain('Escríbeme de nuevo');
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
