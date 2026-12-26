import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { log } from '@platform/logger.js';
import type { Mail } from '@platform/notify/notifier.js';
import { createUser, findUserByLogin, listUsers, redeemLink } from '../accounts.js';
import { takeAccount } from '../dashboard-accounts.js';
import { inviteFirstAdmin } from '../first-admin.js';

// The first administrator's account, at the start (#1390). Invented people.
describe.skipIf(!TEST_DATABASE_URL)('the first administrator', () => {
  const DAY = 24 * 60 * 60_000;
  const dashboard = config.dashboard as { adminEmail: string };
  const before = dashboard.adminEmail;
  let db: Db;
  let drop: () => Promise<void>;
  let mails: Mail[];
  const send = async (mail: Mail) => void mails.push(mail);
  const start = (now?: number) => inviteFirstAdmin({ dashboardUrl: 'https://ronin.example.com', send }, now);
  const tokenIn = (mail: Mail) => new URL(mail.text.split('\n').at(-1)!).searchParams.get('token')!;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  beforeEach(async () => {
    setDb(db);
    for (const table of ['team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users', 'portal_users'] as const)
      await db.deleteFrom(table).execute();
    mails = [];
    vi.stubEnv('DASHBOARD_ADMINS', 'carla-pm,beto-qa');
    dashboard.adminEmail = 'Carla@Example.com';
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    dashboard.adminEmail = before;
    setDb(null);
    await drop();
  });

  it('gets an account and one link, however many times it starts', async () => {
    const started = [await start(), await start()];

    expect(started).toEqual([true, false]);
    expect((await findUserByLogin('carla-pm'))?.email).toBe('carla@example.com');
    expect(mails.map((m) => m.to)).toEqual(['carla@example.com']);
  });

  it('gets another link once theirs ran out, but not with a password already', async () => {
    await start();
    const later = await start(Date.now() + DAY + 60_000);
    await redeemLink(tokenIn(mails[1]), 'hash');

    const withPassword = await start(Date.now() + 3 * DAY);

    expect([later, withPassword]).toEqual([true, false]);
    expect(mails).toHaveLength(2);
  });

  it('is the account they had in the portal, with the same email', async () => {
    const { id } = await createUser({ email: 'carla@example.com', name: 'Carla', grants: [], createdBy: 'x' });

    await start();

    expect((await listUsers()).map((u) => [u.id, u.login])).toEqual([[id, 'carla-pm']]);
  });

  it('is nobody when someone already enters, or .env does not say who', async () => {
    dashboard.adminEmail = '';
    const without = await start();
    dashboard.adminEmail = 'carla@example.com';
    await createUser({ email: 'dana@example.com', name: 'Dana', grants: [], createdBy: 'x', login: 'dana-ops' });

    const withOther = await start();
    await takeAccount('dana-ops');
    vi.stubEnv('DASHBOARD_ADMINS', '');
    const noAdmins = await start();

    expect([without, withOther, noAdmins]).toEqual([false, false, false]);
    expect(mails).toEqual([]);
  });

  it('has the link in the log only when the email does not go out', async () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => {});
    vi.spyOn(log, 'error').mockImplementation(() => {});
    const said = () => info.mock.calls.flat().join('\n');

    await start();
    const sent = said();
    await inviteFirstAdmin(
      {
        dashboardUrl: 'https://ronin.example.com',
        send: async () => {
          throw new Error('sin correo');
        },
      },
      Date.now() + DAY + 60_000,
    );

    expect(sent).not.toContain('token=');
    expect(said()).toContain('https://ronin.example.com/contrasena?token=');
    vi.restoreAllMocks();
  });
});
