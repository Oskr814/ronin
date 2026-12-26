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
const level = { now: 'review' as string };
vi.mock('@domains/develop/autonomy/levels.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/develop/autonomy/levels.js')>()),
  autonomyDb: () => ({}),
  levelOf: async () => level.now,
}));

const { autonomyOnApproval } = await import('../autonomy.js');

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

  it('with a question the person left without an answer, it waits for a dev too (#1467)', async () => {
    level.now = 'free';
    const n = await approved();
    await updateRequest(n, (r) => {
      r.messages.push({
        id: 9,
        from: 'person',
        text: '',
        images: [],
        answers: [{ id: 'a', question: '¿Quién lo ve?', answer: 'No sé', unsure: true }],
        at: new Date().toISOString(),
      });
    });

    const alone = await autonomyOnApproval(
      n,
      vi.fn(async () => {}),
    );

    expect(alone).toBe(false);
    expect((await getRequest(n))?.status).toBe('awaiting-dev');
  });

  it('free: ronin decides it, and its work goes on without a dev', async () => {
    level.now = 'free';
    const n = await approved();
    const launch = vi.fn(async () => {});

    expect(await autonomyOnApproval(n, launch)).toBe(true);
    const decided = (await getRequest(n))!;
    expect(decided).toMatchObject({ status: 'approved', devDecision: { kind: 'review', by: 'ronin', autonomy: 'free' } });
    expect(launch).toHaveBeenCalledWith(n);
  });
});
