import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { addPersonMessage, createRequest, getRequest, updateRequest, type PortalRequest } from '../requests.js';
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
  'conversations',
]);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...args) }));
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
const commentsOn = (number: number) => (legacy.has(number) ? issues.world.comments(legacy.get(number)!).map((c) => c.body) : []);
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/tienda', productRepoPath: '/repo' }] }));

const { listMessages, openConversation } = await import('@domains/chat/store.js');
const { getDb } = await import('@platform/db/db.js');
const { canReplyToTeam, replyToTeam, seenByTeam, writeToPerson } = await import('../team-conversation.js');
const { requestRow, waitsOn } = await import('../board.js');

const PNG = { ext: 'png' as const, data: Buffer.from('x') };

async function teams(over: Partial<PortalRequest> = {}): Promise<number> {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Ana Pérez', grants: [], createdBy: 'oskr814' });
  // Every group on (#461): what these tests check is what each email says.
  await setMailPrefs(user.id, { answer: true, updates: true });
  const r = await createRequest({ userId: user.id, repo: 'acme/tienda', app: 'web', text: 'Un reporte nuevo', images: [] });
  await updateRequest(r.number, (x) => {
    x.status = 'big';
    Object.assign(x, over);
  });
  return r.number;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  sendMail.mockClear();
  issues = new FakeIssues();
  legacy.clear();
});

describe('the team and the person write to each other (#353)', () => {
  it('the team writes: the person gets it by mail, signed as the team, and the request stays as it is', async () => {
    const n = await teams();
    expect(canReplyToTeam((await getRequest(n))!)).toBe(false);
    const r = await writeToPerson(n, { text: '¿Lo necesitas por sucursal o en total?', images: [PNG], by: 'ana-dev' });
    expect(r.status).toBe('big');
    expect(r.messages.at(-1)).toMatchObject({
      from: 'team',
      by: 'ana-dev',
      text: '¿Lo necesitas por sucursal o en total?',
      images: [expect.stringMatching(/\.png$/)],
    });
    expect((await getRequest(n))?.events?.map((e) => e.kind)).toEqual(['team-message', 'mail']);
    const mail = sendMail.mock.calls[0][0] as { subject: string; text: string };
    expect(mail.subject).toBe(`El equipo te escribió sobre tu pedido P-${n}`);
    expect(mail.text).toContain('¿Lo necesitas por sucursal o en total?');
    expect(mail.text).not.toContain('ana-dev');
    // No issue yet: nothing to copy; it goes in its body when it opens.
    expect(legacy.size).toBe(0);
    expect(canReplyToTeam(r)).toBe(true);
  });

  it('the person answers the team: the team hears it, the issue gets both, and ronin is not woken', async () => {
    const n = await teams({ status: 'approved', issue: { number: 31, url: 'u' } });
    await writeToPerson(n, { text: 'Hola @alguien', images: [], by: 'ana-dev' });
    expect(commentsOn(31)).toEqual([expect.stringContaining('**Equipo → persona (ana-dev, desde el tablero)**')]);
    expect(commentsOn(31)[0]).toContain('> Hola @​alguien');
    sendMail.mockClear();
    const r = await replyToTeam(n, 'Por sucursal.', []);
    expect(r).toMatchObject({ status: 'approved', personReplied: expect.any(String) });
    expect(r.messages.at(-1)).toMatchObject({ from: 'person', to: 'team', text: 'Por sucursal.' });
    expect(r.worker).toBeUndefined();
    expect(waitsOn(r)).toBe('team');
    expect(sendMail.mock.calls[0][0]).toMatchObject({
      subject: expect.stringContaining(`Ana Pérez respondió sobre el pedido P-${n}`),
      text: expect.stringContaining('Por sucursal.'),
    });
    expect(commentsOn(31)).toHaveLength(2);
    expect(commentsOn(31)[1]).toContain('**Persona → equipo (Ana Pérez, desde el portal)**');
    // Opened from the tablero, or answered: it's seen.
    await seenByTeam(n);
    expect((await getRequest(n))?.personReplied).toBeUndefined();
  });

  it("doesn't sign the copy on the issue in a personal install (#1394)", async () => {
    issues = new FakeIssues({ actor: { profile: 'personal', identity: { id: '9', login: 'dev-ejemplo' } } });
    const n = await teams({ status: 'approved', issue: { number: 33, url: 'u' } });

    await writeToPerson(n, { text: 'Hola', images: [], by: 'ana-dev' });

    expect(commentsOn(33)[0]).not.toContain('🤖');
  });

  it('the list says the team wrote last, until the person answers', async () => {
    const n = await teams({ issue: { number: 32, url: 'u' } });
    const row = async () => requestRow((await getRequest(n))!, undefined, [], []).teamWrote;
    expect(await row()).toBeNull();
    await writeToPerson(n, { text: '¿Por sucursal?', images: [], by: 'ana-dev' });
    expect(await row()).toMatchObject({ by: 'ana-dev', at: expect.any(String) });
    await replyToTeam(n, 'Sí.', []);
    expect(await row()).toBeNull();
    await updateRequest(n, (r) => {
      r.status = 'resolved';
    });
    await writeToPerson(n, { text: 'x', images: [], by: 'ana-dev' }).catch(() => {});
    expect(await row()).toBeNull();
  });

  it('only while the team has it, and the person only answers once the team wrote', async () => {
    const closed = await teams({ status: 'done' });
    await expect(writeToPerson(closed, { text: 'Hola', images: [], by: 'ana-dev' })).rejects.toThrow(/ya no está en manos del equipo/);
    const quiet = await teams();
    await expect(replyToTeam(quiet, 'Hola', [])).rejects.toThrow(/no espera una respuesta/);
    await expect(writeToPerson(quiet, { text: ' ', images: [], by: 'ana-dev' })).rejects.toThrow(/Escribe algo/);
    // Writing to ronin is still what it was.
    await expect(addPersonMessage(quiet, 'Hola', [])).rejects.toThrow(/no espera una respuesta/);
  });

  it("leaves the person's answer in the team's chat about the request, only when there is one (#1467)", async () => {
    // Arrange
    const [n, quiet] = [await teams(), await teams()];
    for (const request of [n, quiet]) await writeToPerson(request, { text: '¿Solo en Facturas?', images: [], by: 'ana-dev' });
    const conversation = await openConversation(getDb(), 'acme/tienda', { item: `P-${n}`, kind: 'request', related: [] });

    // Act
    await replyToTeam(n, 'Sí, solo ahí.', []);
    await replyToTeam(quiet, 'En las dos.', []);

    // Assert
    const { messages } = await listMessages(getDb(), conversation.id, 'ana-dev');
    expect(messages.map((m) => [m.kind, m.text])).toEqual([['ronin', '**Ana respondió:**\n\n> Sí, solo ahí.']]);
    expect(await getDb().selectFrom('conversations').select('id').execute()).toHaveLength(1);
  });
});
