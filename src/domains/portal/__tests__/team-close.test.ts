import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { createRequest, getRequest, updateRequest, updateUnlessClosed, type PortalRequest, type RequestStatus } from '../requests.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { NOT_CONNECTED } from '@platform/integrations/registry/code-of.js';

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
const sendMail = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...args) }));
// A request's GitHub issue from before #838, through the issues contract:
// the fake tracker, one work per issue number. Who closes it is their
// account in «Mis cuentas», when they connected one.
let issues = new FakeIssues();
const legacy = new Map<number, ExternalRef>();
vi.mock('../tracker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tracker.js')>()),
  legacyIssue: async (_repo: string, number: number) => {
    if (!legacy.has(number)) legacy.set(number, issues.world.createWork({ title: `#${number}` }));

    return { issues, ref: legacy.get(number)!, code: {} };
  },
}));
const ANA = { id: '21', login: 'ana-dev' };
const accounts = new Map<string, IdentityRef>();
vi.mock('@platform/integrations/registry/code-of.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/code-of.js')>()),
  personIdentity: async (login: string) => {
    const account = accounts.get(login);
    if (!account) throw new IntegrationError('unauthorized', NOT_CONNECTED);

    return account;
  },
}));

const { parseCloseReason, teamClose } = await import('../team-close.js');

async function request(over: Partial<PortalRequest> = {}): Promise<number> {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Ana Pérez', grants: [], createdBy: 'oskr814' });
  // Every group on (#461): what these tests check is what each email says.
  await setMailPrefs(user.id, { answer: true, updates: true });
  const r = await createRequest({ userId: user.id, repo: 'acme/tienda', app: 'backoffice', text: 'El total en negrita', images: [] });
  await updateRequest(r.number, (x) => {
    Object.assign(x, over);
  });
  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  sendMail.mockClear();
  issues = new FakeIssues();
  legacy.clear();
  accounts.clear();
  accounts.set('ana-dev', ANA);
});

// What was written on that issue, by whom, and whether it's closed and why.
async function legacyState(number: number) {
  const ref = legacy.get(number)!;
  const work = await issues.get(ref);

  return { comments: issues.world.comments(ref).map((c) => ({ body: c.body, author: c.author })), status: work.status, reason: work.closedReason };
}

describe('the team closes a request from the tablero (#404)', () => {
  it('asks for a reason', () => {
    expect(parseCloseReason({ reason: '  Ya existe  ' })).toBe('Ya existe');
    expect(() => parseCloseReason({ reason: ' ' })).toThrow(/motivo/);
    expect(() => parseCloseReason({})).toThrow(/motivo/);
  });

  it('declines it with the reason, which the person gets in the portal and by mail', async () => {
    for (const status of ['thinking', 'asking', 'answered', 'interviewing', 'confirming', 'proposed'] as RequestStatus[]) {
      sendMail.mockClear();
      const n = await request({ status, worker: { pid: 1, since: '' } });
      const closed = await teamClose(n, { reason: 'Esa pantalla se rehace el mes que viene.', by: 'ana-dev' });
      expect(closed, status).toMatchObject({ status: 'declined', closeNote: { text: 'Esa pantalla se rehace el mes que viene.', by: 'ana-dev' } });
      expect(closed.worker).toBeUndefined();
      expect(closed.messages.at(-1)).toMatchObject({ from: 'ronin', text: expect.stringContaining('Esa pantalla se rehace el mes que viene.') });
      expect(closed.events?.find((e) => e.kind === 'closed')).toMatchObject({ status: 'declined', by: 'ana-dev' });
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail.mock.calls[0][0]).toMatchObject({
        subject: expect.stringMatching(/^Revisamos tu pedido/),
        text: expect.stringContaining('Esa pantalla se rehace'),
      });
    }
  });

  it("not with an issue, nor once it's the team's or closed", async () => {
    const withIssue = await request({ status: 'asking', issue: { number: 4, url: 'u' } });
    await expect(teamClose(withIssue, { reason: 'x', by: 'ana-dev' })).rejects.toThrow(/ya no se puede cerrar/);
    for (const status of ['minor', 'reproducing', 'awaiting-dev', 'approved', 'big', 'done', 'declined', 'cancelled'] as RequestStatus[]) {
      const n = await request({ status });
      await expect(teamClose(n, { reason: 'x', by: 'ana-dev' }), status).rejects.toThrow(/ya no se puede cerrar/);
      expect((await getRequest(n))?.status).toBe(status);
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('a big one closes with its issue, as whoever closes it, with the reason', async () => {
    const n = await request({ status: 'big', issue: { number: 40, url: 'u' } });

    const closed = await teamClose(n, { reason: 'Lo cubre otro pedido.', by: 'ana-dev' });

    expect(await legacyState(40)).toEqual({
      comments: [{ body: expect.stringContaining('> Lo cubre otro pedido.'), author: ANA }],
      status: 'closed',
      reason: 'not_planned',
    });
    expect(closed).toMatchObject({ status: 'declined', closeNote: { text: 'Lo cubre otro pedido.', by: 'ana-dev' } });
    expect(closed.messages.at(-1)?.text).toContain('Lo cubre otro pedido.');
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('a big one needs the account of whoever closes it', async () => {
    const n = await request({ status: 'big', issue: { number: 43, url: 'u' } });

    await expect(teamClose(n, { reason: 'x', by: 'otro-dev' })).rejects.toThrow(NOT_CONNECTED);

    const r = await getRequest(n);
    expect(r).toMatchObject({ status: 'big' });
    expect(r?.closeNote).toBeUndefined();
    expect(await legacyState(43)).toMatchObject({ comments: [], status: 'open' });
  });

  it("a big one whose issue doesn't close stays open, without the reason", async () => {
    const n = await request({ status: 'big', issue: { number: 41, url: 'u' } });
    issues.failures.failNext('close', new IntegrationError('forbidden', '403'));

    await expect(teamClose(n, { reason: 'No.', by: 'ana-dev' })).rejects.toThrow('403');

    const r = await getRequest(n);
    expect(r?.status).toBe('big');
    expect(r?.closeNote).toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("a big one its issue's webhook declined first isn't declined twice", async () => {
    const n = await request({ status: 'big', issue: { number: 42, url: 'u' } });
    const close = issues.close.bind(issues);
    vi.spyOn(issues, 'close').mockImplementationOnce(async (...args) => {
      await updateRequest(n, (r) => {
        r.status = 'declined';
      });
      return close(...args);
    });

    const closed = await teamClose(n, { reason: 'No.', by: 'ana-dev' });

    expect(closed.status).toBe('declined');
    expect(closed.events?.filter((e) => e.kind === 'closed') ?? []).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('a worker still reading it finishes and leaves it closed', async () => {
    const n = await request({ status: 'thinking' });
    await teamClose(n, { reason: 'No aplica.', by: 'ana-dev' });
    expect(
      await updateUnlessClosed(n, (r) => {
        r.status = 'asking';
      }),
    ).toBeUndefined();
    expect((await getRequest(n))?.status).toBe('declined');
  });
});
