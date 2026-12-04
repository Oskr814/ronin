import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createUser } from '@domains/access/accounts.js';
import { createRequest, getRequest, updateRequest, type PortalRequest } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';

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
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: vi.fn(async () => {}) }));
const level = { now: 'review' as string, windowMs: 24 * 60 * 60 * 1000 };
const lowerLevel = vi.fn(async () => 'tacit');
vi.mock('@domains/develop/autonomy/levels.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/develop/autonomy/levels.js')>()),
  autonomyDb: () => ({}),
  levelOf: async () => level.now,
  tacitWindowOf: async () => level.windowMs,
  lowerLevel: (...args: unknown[]) => lowerLevel(...(args as [])),
}));
const pr = { state: 'OPEN', reviewDecision: '', headRefOid: 'sha1' };
const files = { now: [{ path: 'apps/backoffice/src/Orders.tsx', added: false }] };
vi.mock('@platform/github/github.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/github/github.js')>()),
  getPullRequestStatus: async () => pr,
  getPrFileStatuses: async () => files.now,
}));
vi.mock('@platform/agents/zones.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/zones.js')>()),
  readZones: async () => [],
}));
const recordOwnApproval = vi.fn(async () => {});
vi.mock('@platform/state/local-state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/state/local-state.js')>()),
  recordOwnApproval: (...args: unknown[]) => recordOwnApproval(...(args as [])),
}));
vi.mock('@platform/agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: 'acme/tienda', productRepoPath: '/tmp/r', worktreeBasePath: '/tmp/w' }),
}));

const { autonomyOnApproval, autonomyStep } = await import('../autonomy.js');

const technical: NonNullable<PortalRequest['technical']> = {
  proposal: {
    files: ['apps/backoffice/src/Orders.tsx'],
    creates: { screen: false, route: false, endpoint: false },
    schema: false,
    dependencies: [],
    integrations: [],
    approach: '',
    ruleDefined: true,
    found: true,
  },
  estimate: { scope: 'A1', reasons: [] },
  at: '',
};

async function approved(over: Partial<PortalRequest> = {}): Promise<number> {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Ana Pérez', grants: [], createdBy: 'oskr814' });
  const r = await createRequest({ userId: user.id, repo: 'acme/tienda', app: 'backoffice', text: 'El total en negrita', images: [] });
  await updateRequest(r.number, (x) => {
    x.status = 'awaiting-dev';
    x.verdict = { kind: 'minor', proposal: 'El total en negrita.', summary: 's', at: '' };
    x.technical = technical;
    Object.assign(x, over);
  });
  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  level.now = 'review';
  files.now = [{ path: 'apps/backoffice/src/Orders.tsx', added: false }];
  Object.assign(pr, { state: 'OPEN', reviewDecision: '', headRefOid: 'sha1' });
  recordOwnApproval.mockClear();
  lowerLevel.mockClear();
});

describe('a portal request by the autonomy of its app and scope (#739)', () => {
  it('review: a dev decides, as before', async () => {
    const n = await approved();

    expect(
      await autonomyOnApproval(
        n,
        vi.fn(async () => {}),
      ),
    ).toBe(false);
    expect((await getRequest(n))?.status).toBe('awaiting-dev');
  });

  it('shadow: a dev decides, and ronin notes what it would have done', async () => {
    level.now = 'shadow';
    const n = await approved();

    expect(
      await autonomyOnApproval(
        n,
        vi.fn(async () => {}),
      ),
    ).toBe(false);
    expect((await getRequest(n))?.shadow).toMatchObject({ scope: 'A1', wouldRelease: true });
  });

  it('with points left for the dev to decide, ronin wouldn’t go alone, in shadow or free', async () => {
    const team = { changes: [], tests: [], decide: ['¿También en la pestaña Surtidos?'], risks: [] };
    const prototypes = [{ round: 1, summary: 's', team, messageId: 1, at: '' }];
    const shadow = await approved({ prototypes });
    const free = await approved({ prototypes });

    level.now = 'shadow';
    await autonomyOnApproval(
      shadow,
      vi.fn(async () => {}),
    );
    level.now = 'free';
    const alone = await autonomyOnApproval(
      free,
      vi.fn(async () => {}),
    );

    expect((await getRequest(shadow))?.shadow).toMatchObject({ wouldRelease: false, points: 1 });
    expect(alone).toBe(false);
    expect((await getRequest(free))?.status).toBe('awaiting-dev');
    expect((await getRequest(free))?.events?.at(-1)).toMatchObject({
      kind: 'autonomy',
      step: 'fallback',
      text: 'queda para un dev: hay un punto para decidir antes de aprobar',
    });
  });

  it('free: ronin decides it, and approves its PR in ronin when the diff passes the gates', async () => {
    level.now = 'free';
    const n = await approved();
    const launch = vi.fn(async () => {});

    expect(await autonomyOnApproval(n, launch)).toBe(true);
    const decided = (await getRequest(n))!;
    expect(decided).toMatchObject({ status: 'approved', devDecision: { kind: 'review', by: 'ronin', autonomy: 'free' } });
    expect(launch).toHaveBeenCalledWith(n);

    const step = await autonomyStep({ ...decided, pr: 40 });
    expect(step).toBe('approved');
    expect(recordOwnApproval).toHaveBeenCalledWith(40, { sha: 'sha1', by: 'ronin', at: expect.any(String) });
  });

  it('a diff past the proposal goes back to a dev, once per head', async () => {
    const n = await approved({ status: 'approved', devDecision: { kind: 'review', by: 'ronin', at: '', autonomy: 'free' }, pr: 40 });
    files.now = [...files.now, { path: 'apps/backoffice/src/Other.tsx', added: false }];

    expect(await autonomyStep((await getRequest(n))!)).toBe('fallback');
    expect(await autonomyStep((await getRequest(n))!)).toBe('fallback');

    const r = (await getRequest(n))!;
    expect(r.autonomy?.reasons).toEqual(['tocó lo que la propuesta técnica no nombraba: apps/backoffice/src/Other.tsx']);
    expect(r.events?.filter((e) => e.kind === 'autonomy' && e.step === 'fallback')).toHaveLength(1);
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('tacit: waits its window, then approves; someone asking for changes stops it and lowers the level', async () => {
    const n = await approved({ status: 'approved', devDecision: { kind: 'review', by: 'ronin', at: '', autonomy: 'tacit' }, pr: 40 });
    const t0 = new Date('2026-11-23T10:00:00Z');

    expect(await autonomyStep((await getRequest(n))!, t0)).toBe('window');
    expect(await autonomyStep((await getRequest(n))!, new Date('2026-11-23T20:00:00Z'))).toBe('window');
    expect(recordOwnApproval).not.toHaveBeenCalled();
    expect(await autonomyStep((await getRequest(n))!, new Date('2026-11-24T10:00:01Z'))).toBe('approved');

    const other = await approved({ status: 'approved', devDecision: { kind: 'review', by: 'ronin', at: '', autonomy: 'tacit' }, pr: 41 });
    pr.reviewDecision = 'CHANGES_REQUESTED';
    expect(await autonomyStep((await getRequest(other))!, t0)).toBe('stopped');
    expect(lowerLevel).toHaveBeenCalledOnce();
    expect(await autonomyStep((await getRequest(other))!, t0)).toBe('none');
  });

  it('tacit: waits the window of its scope, fixed when it starts', async () => {
    pr.reviewDecision = '';
    level.windowMs = 2 * 60 * 60 * 1000;
    const n = await approved({ status: 'approved', devDecision: { kind: 'review', by: 'ronin', at: '', autonomy: 'tacit' }, pr: 42 });
    const t0 = new Date('2026-11-23T10:00:00Z');

    expect(await autonomyStep((await getRequest(n))!, t0)).toBe('window');
    level.windowMs = 48 * 60 * 60 * 1000;
    const atOneHour = await autonomyStep((await getRequest(n))!, new Date('2026-11-23T11:00:00Z'));
    const atTwoHours = await autonomyStep((await getRequest(n))!, new Date('2026-11-23T12:00:01Z'));

    expect(atOneHour).toBe('window');
    expect(atTwoHours).toBe('approved');
    expect((await getRequest(n))!.autonomy?.until).toBe('2026-11-23T12:00:00.000Z');
    level.windowMs = 24 * 60 * 60 * 1000;
  });
});
