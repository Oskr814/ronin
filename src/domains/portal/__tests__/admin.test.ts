import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { getUser, setLogin } from '@domains/access/accounts.js';
import { createRequest } from '../requests.js';
import { portalAdminView, runPortalAdmin } from '../admin.js';
import type { PortalAdminContext } from '../types.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

// The accounts, the team and the Registro, in the database (#831).
useTestDb(['portal_users', 'portal_requests', 'settings_log', 'team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users']);

const send = vi.fn(async () => {});
const ctx: PortalAdminContext = {
  url: 'https://ronin-agent.example.com',
  enabled: true,
  dailyLimit: 5,
  dashboardUrl: 'https://media.example.ts.net:8443',
  requestsInDashboard: false,
  admin: 'oskr814',
  send,
  entries: [
    { productRepo: 'northwind/shoppingcart', productRepoPath: '/x', portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' } } } },
    { productRepo: 'Contoso/contoso', productRepoPath: '/y', portal: { name: 'Contoso', apps: { webapp: { name: 'Webapp' } } } },
  ],
};
const grant = { repo: 'northwind/shoppingcart', app: 'backoffice' };

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  send.mockReset();
  send.mockResolvedValue(undefined);
});

describe('portal admin', () => {
  it('creates an account and emails the invitation with the link and the apps it can ask in', async () => {
    const out = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'MF@example.com', name: 'María', grants: [grant], dailyLimit: 3 });
    expect(out).toMatchObject({
      sent: true,
      user: { email: 'mf@example.com', name: 'María', grants: [grant], dailyLimit: 3, hasPassword: false, link: { kind: 'invite' }, createdBy: 'oskr814' },
    });
    expect(out).not.toHaveProperty('url');
    const [mail, from] = send.mock.calls[0] as unknown as [{ to: string; subject: string; text: string; html: string }, string];
    expect(mail).toMatchObject({ to: 'mf@example.com', subject: 'Te dieron acceso al portal de pedidos de ajustes' });
    expect(mail.text).toContain('Northwind · Backoffice');
    expect(mail.text).toMatch(/https:\/\/ronin-agent\.example\.com\/contrasena#t=[\w-]{40,}/);
    expect(from).toBe('ronin · Pedidos de ajustes');
  });

  it('hands the link to the admin when the email fails', async () => {
    send.mockRejectedValue(new Error('SMTP caído'));
    const out = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'mf@example.com', name: 'María', grants: [] });
    expect(out).toMatchObject({ sent: false, url: expect.stringMatching(/\/contrasena#t=/) });
    expect((await portalAdminView(ctx)).users).toHaveLength(1);
  });

  it('only grants apps of the portal', async () => {
    await expect(
      runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: [{ repo: 'northwind/shoppingcart', app: 'tienda' }] }),
    ).rejects.toThrow(/no está en el portal/);
    await expect(runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: 'todo' })).rejects.toThrow(/no está en el portal/);
  });

  it('keeps a grant for an app that left the portal while the admin edits the others, without giving it to anyone else', async () => {
    const tienda = { repo: 'northwind/shoppingcart', app: 'tienda' };
    const withTienda = {
      ...ctx,
      entries: [{ ...ctx.entries[0], portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' }, tienda: { name: 'Tienda' } } } }, ctx.entries[1]],
    };
    const { user } = await runPortalAdmin(withTienda, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: [tienda] });

    const edited = await runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}`, { grants: [tienda, grant] });
    const other = runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'jp@x.com', name: 'Juan', grants: [tienda] });

    expect(edited.user.grants).toEqual([tienda, grant]);
    await expect(other).rejects.toThrow(/no está en el portal/);
  });

  it('edits and disables an account, and sends a new link: an invitation until it has a password', async () => {
    const { user } = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: [] });
    const edited = await runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}`, {
      name: 'María F.',
      grants: [grant, { repo: 'Contoso/contoso', app: 'webapp' }],
      dailyLimit: null,
    });
    expect(edited.user).toMatchObject({ name: 'María F.', grants: [grant, { repo: 'Contoso/contoso', app: 'webapp' }] });

    send.mockClear();
    await runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}/link`, {});
    expect((send.mock.calls[0] as unknown as [{ subject: string }])[0].subject).toMatch(/Te dieron acceso/);

    const off = await runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}`, { disabled: true });
    expect(off.user).toMatchObject({ disabled: true });
    expect((await getUser(user.id))?.link).toBeUndefined();
    await expect(runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}/link`, {})).rejects.toThrow(/desactivada/);
  });

  it('does not let an admin disable their own account, the one they enter the dashboard with', async () => {
    const { user } = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'yo@x.com', name: 'Yo', grants: [] });
    await setLogin(user.id, ctx.admin);

    const off = runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}`, { disabled: true });

    await expect(off).rejects.toThrow(/Es tu cuenta/);
    expect((await getUser(user.id))?.disabled).toBe(false);
  });

  it('lists the apps that can be granted and the accounts, never a hash', async () => {
    await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: [grant] });
    const view = await portalAdminView(ctx);
    expect(view.apps.map((a) => `${a.org} · ${a.name}`)).toEqual(['Northwind · Backoffice', 'Contoso · Webapp']);
    expect(JSON.stringify(view)).not.toMatch(/tokenHash|passwordHash/);
  });

  it("shows each account's requests today against its daily limit", async () => {
    const { user: mf } = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: [grant], dailyLimit: 2 });
    const { user: jp } = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'jp@x.com', name: 'Juan', grants: [grant] });
    await createRequest({ userId: mf.id, repo: 'northwind/shoppingcart', app: 'backoffice', text: 'uno', images: [] });
    await createRequest({ userId: mf.id, repo: 'northwind/shoppingcart', app: 'backoffice', text: 'dos', images: [] });
    await createRequest(
      { userId: jp.id, repo: 'northwind/shoppingcart', app: 'backoffice', text: 'de ayer', images: [] },
      new Date(Date.now() - 3 * 24 * 3600_000),
    );
    const users = (await portalAdminView(ctx)).users;
    expect(users.map((u) => [u.name, u.today])).toEqual([
      ['Juan', { used: 0, limit: 5 }],
      ['María', { used: 2, limit: 2 }],
    ]);
  });

  it('records each change in the Registro of Ajustes (#174)', async () => {
    const { user } = await runPortalAdmin(ctx, '/api/portal-admin/users', { email: 'persona@x.com', name: 'María', grants: [grant] });
    await runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}`, { name: 'María José', dailyLimit: 9, disabled: true });
    const { readSettingsLog } = await import('@domains/workspaces/settings.js');
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual([
      'Usuarios · persona@x.com · cuenta: activa → desactivada',
      'Usuarios · persona@x.com · pedidos por día: el de General → 9',
      'Usuarios · persona@x.com · nombre: María → María José',
      'Usuarios · persona@x.com: — → invitado al portal',
    ]);
  });

  it('refuses to change anything while the portal is not configured', async () => {
    await expect(runPortalAdmin({ ...ctx, enabled: false }, '/api/portal-admin/users', { email: 'mf@x.com', name: 'María', grants: [] })).rejects.toThrow(
      /no está configurado/,
    );
  });

  describe('the role Pedidos (#1467)', () => {
    const on = { ...ctx, requestsInDashboard: true };
    const invited = { email: 'laura@example.com', name: 'Laura', grants: [grant] };

    it('needs the setting on to be given', async () => {
      const { user } = (await runPortalAdmin(ctx, '/api/portal-admin/users', invited)) as { user: { id: string } };

      const given = runPortalAdmin(ctx, `/api/portal-admin/users/${user.id}`, { asksInDashboard: true });

      await expect(given).rejects.toThrow('está apagado');
      expect((await getUser(user.id))?.asksInDashboard).toBeUndefined();
    });

    it('invites to the dashboard, and is taken away with the setting off too', async () => {
      const out = (await runPortalAdmin(on, '/api/portal-admin/users', { ...invited, asksInDashboard: true })) as { user: { id: string } };
      const mail = (send.mock.calls as unknown as Array<[{ text: string }]>)[0][0];

      await runPortalAdmin(ctx, `/api/portal-admin/users/${out.user.id}`, { asksInDashboard: false });

      expect(mail.text).toContain('https://media.example.ts.net:8443/contrasena?token=');
      expect((await getUser(out.user.id))?.asksInDashboard).toBeUndefined();
    });

    it('is not for an account of the team, and joining the team takes it away for good', async () => {
      const { user } = (await runPortalAdmin(on, '/api/portal-admin/users', { ...invited, asksInDashboard: true })) as { user: { id: string } };

      await setLogin(user.id, 'laura');
      const again = runPortalAdmin(on, `/api/portal-admin/users/${user.id}`, { asksInDashboard: true });

      await expect(again).rejects.toThrow('del equipo');
      await setLogin(user.id, null);
      expect((await getUser(user.id))?.asksInDashboard).toBeUndefined();
    });
  });
});
