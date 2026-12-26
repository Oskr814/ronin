import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { recordRelease, settleRelease } from '@domains/model/releases.js';
import type { RequestProgress } from '../tracker.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The portal and the releases are in the database (#831).
const db = useTestDb(['portal_requests', 'portal_users', 'change_releases', 'events', 'locks', 'lock_waits']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo' }) }));
// Where each request's work is in the model, by its id.
const model = new Map<string, RequestProgress>();
vi.mock('../tracker.js', () => ({ requestWorkProgress: async (_db: unknown, work: { id: string }) => model.get(work.id) ?? null }));

const sendMail = vi.hoisted(() => vi.fn(async (_mail: { to: string; subject: string }) => {}));
vi.mock('@platform/notify/notifier.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/notify/notifier.js')>()),
  sendMail,
}));

const { createUser } = await import('@domains/access/accounts.js');
const { createRequest, getRequest, updateRequest } = await import('../requests.js');
const { releaseRepos, syncRequestReleases } = await import('../releases.js');

const REPO = 'northwind/shoppingcart';
const AT = '2026-12-05T10:00:00.000Z';
const ENDED = '2026-12-05T10:20:00.000Z';
const work = { id: 'w1', key: 'ENG-1', url: '', ref: { connectionId: 'c1', kind: 'work' as const, id: 'l-1' } };

async function request(over: Record<string, unknown>): Promise<number> {
  const r = await createRequest({ userId: 'u1', repo: REPO, app: 'backoffice', text: 'El total en negrita', images: [] });
  await updateRequest(r.number, (x) => Object.assign(x, over));

  return r.number;
}

const publish = (tag: string, prs: number[], prerelease = false) => recordRelease(db(), { repo: REPO, tag, prerelease, prs, at: AT });
const settle = (tag: string, state: 'deployed' | 'failed') => settleRelease(db(), { repo: REPO, tag, state, endedAt: ENDED });
const deploys = async (n: number) => ((await getRequest(n))!.events ?? []).filter((e) => e.kind === 'deploy').map((e) => [e.tag, e.state, e.prerelease]);

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  model.clear();
});

describe('the releases of a request, from the model (#838)', () => {
  it('notes each state of the release its pull request went out in, and is live once it deployed', async () => {
    const n = await request({ status: 'done', pr: 3 });

    await publish('v1.0.1', [3]);
    await syncRequestReleases();
    const published = await deploys(n);
    await settle('v1.0.1', 'deployed');
    await syncRequestReleases();
    await syncRequestReleases();

    expect(published).toEqual([['v1.0.1', 'published', false]]);
    expect(await deploys(n)).toEqual([
      ['v1.0.1', 'published', false],
      ['v1.0.1', 'deployed', false],
    ]);
    expect((await getRequest(n))!.deployed).toEqual({ tag: 'v1.0.1', at: ENDED });
    expect(await releaseRepos()).toEqual([]);
  });

  it('tells whoever asked to hear it, once, when it is live (#1467)', async () => {
    const reader = await createUser({ email: 'persona@gmail.com', name: 'Laura', grants: [{ repo: REPO, app: 'backoffice' }], createdBy: 'ana' });
    await request({ status: 'done', pr: 3, followers: [reader.id, 'una-cuenta-que-ya-no-esta'] });

    await publish('v1.0.1', [3]);
    await syncRequestReleases();
    const published = sendMail.mock.calls.length;
    await settle('v1.0.1', 'deployed');
    await syncRequestReleases();
    await syncRequestReleases();

    expect(published).toBe(0);
    expect(sendMail.mock.calls.map(([mail]) => [mail.to, mail.subject])).toEqual([['persona@gmail.com', 'Ya está en la aplicación: El total en negrita']]);
  });

  it('notes a pre-release and a failed release, without taking them for live', async () => {
    const n = await request({ status: 'done', pr: 3 });

    await publish('rc1', [3], true);
    await settle('rc1', 'deployed');
    await publish('v1.0.1', [3]);
    await settle('v1.0.1', 'failed');
    await syncRequestReleases();

    expect(await deploys(n)).toEqual([
      ['rc1', 'deployed', true],
      ['v1.0.1', 'failed', false],
    ]);
    expect((await getRequest(n))!.deployed).toBeUndefined();
    expect(await releaseRepos()).toEqual([REPO]);
  });

  it('a big one is live once every merged slice of its work is', async () => {
    const n = await request({ status: 'resolved', work });
    model.set('w1', {
      state: 'done',
      changes: [
        { pr: 4, state: 'merged' },
        { pr: 5, state: 'merged' },
        { pr: 6, state: 'closed' },
      ],
    } as RequestProgress);

    await publish('v1.0.1', [4]);
    await settle('v1.0.1', 'deployed');
    await syncRequestReleases();
    const halfway = (await getRequest(n))!.deployed;
    await publish('v1.0.2', [5]);
    await settle('v1.0.2', 'deployed');
    await syncRequestReleases();

    expect(halfway).toBeUndefined();
    expect((await getRequest(n))!.deployed).toEqual({ tag: 'v1.0.2', at: ENDED });
  });

  it('leaves alone a request still being worked on, and another repo’s', async () => {
    const fixing = await request({ status: 'fixing', pr: 3 });
    const other = await request({ status: 'done', pr: 3, repo: 'contoso/contoso' });

    await publish('v1.0.1', [3]);
    await settle('v1.0.1', 'deployed');
    await syncRequestReleases();

    expect(await deploys(fixing)).toEqual([['v1.0.1', 'deployed', false]]);
    expect((await getRequest(fixing))!.deployed).toBeUndefined();
    expect(await deploys(other)).toEqual([]);
  });
});
