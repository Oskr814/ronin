import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createUser, getUser, MAIL_DEFAULTS, mailPrefs, setMailPrefs } from './accounts.js';
import { closedMail, deployedMail, reminderMail } from './mail.js';
import { createRequest, getRequest } from './requests.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...args) }));

const { sendPortalMails, sendRequestsMail } = await import('./notify.js');

const sent = () => sendMail.mock.calls.map((c) => (c[0] as { subject: string }).subject);
const mails = async (n: number) => ((await getRequest(n))!.events ?? []).filter((e) => e.kind === 'mail');

async function request() {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Ana Pérez', grants: [], createdBy: 'oskr814' });
  const r = await createRequest({ userId: user.id, repo: 'acme/tienda', app: 'backoffice', text: 'El total en negrita', images: [] });
  return { user, r };
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  sendMail.mockClear();
});

describe('the emails a person chose (#461)', () => {
  it('by default only says when it is live: the rest is noted as turned off, not as failed', async () => {
    const { user, r } = await request();
    const team = { to: 'equipo@example.com', subject: 'Pedido para el equipo', text: '', team: true };
    await sendPortalMails(r, [reminderMail(r, user, config.portal.url, new Date(), 'UTC'), closedMail(r, user, config.portal.url), team]);
    expect(sent()).toEqual(['Pedido para el equipo']);
    expect((await mails(r.number)).map((e) => ({ subject: (e as { subject: string }).subject, muted: (e as { muted?: boolean }).muted ?? false }))).toEqual([
      { subject: `Tu pedido espera tu respuesta: ${r.title}`, muted: true },
      { subject: `Revisamos tu pedido: ${r.title}`, muted: true },
      { subject: 'Pedido para el equipo', muted: false },
    ]);
    await sendRequestsMail([r], deployedMail([r], user, config.portal.url));
    expect(sent()).toEqual(['Pedido para el equipo', `Ya está en la aplicación: ${r.title}`]);
  });

  it('sends what they turned on, and stops what they turned off', async () => {
    const { user, r } = await request();
    await setMailPrefs(user.id, { answer: true, deployed: false });
    await sendPortalMails(r, [reminderMail(r, user, config.portal.url, new Date(), 'UTC')]);
    await sendRequestsMail([r], deployedMail([r], user, config.portal.url));
    expect(sent()).toEqual([`Tu pedido espera tu respuesta: ${r.title}`]);
  });

  it('keeps only what differs from the default on the account', async () => {
    const { user } = await request();
    expect(mailPrefs(user)).toEqual(MAIL_DEFAULTS);
    expect(await setMailPrefs(user.id, { updates: true })).toEqual({ answer: false, updates: true, deployed: true });
    expect((await getUser(user.id))?.mails).toEqual({ updates: true });
    await setMailPrefs(user.id, { updates: false });
    expect((await getUser(user.id))?.mails).toBeUndefined();
  });
});
