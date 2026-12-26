// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { Portal, PortalUser } from './model.js';
import { Settings } from './Settings.js';

// The role of an account that asks (#1467): Usuario, or Pedidos when the setting is on.

const LAURA: PortalUser = {
  id: 'cuenta-1',
  name: 'Laura',
  email: 'persona@gmail.com',
  grants: [],
  disabled: false,
  hasPassword: true,
  createdBy: 'ana-dev',
};
let portal: Portal;
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  portal = { dailyLimit: 5, requestsInDashboard: true, apps: [], users: [LAURA] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Partial<PortalUser>;
        calls.push({ path, body });

        return json({ user: { ...LAURA, ...body } });
      }
      if (path === '/api/portal-admin') return json(portal);
      if (path === '/api/settings/users') return json({ people: [] });

      return json({ admin: true, valores: [], cuentas: [], workspaces: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = () => {
  Object.assign(S.aj, { sec: 'usuarios', login: null, repo: null, cuenta: LAURA.id, f: null, integration: null, workspace: null });

  return showPage(<Settings />, { snap: testSnapshot({ portalAdmin: true }) });
};

describe('the role of an account that asks', () => {
  it('gives the role Pedidos', async () => {
    show();
    const asks = await screen.findByRole('button', { name: 'Pedidos' });

    fireEvent.click(asks);

    await waitFor(() => expect(calls).toEqual([{ path: '/api/portal-admin/users/cuenta-1', body: { asksInDashboard: true } }]));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pedidos' }).getAttribute('aria-pressed')).toBe('true'));
  });

  it('offers nothing to choose with the setting off', async () => {
    portal.requestsInDashboard = false;

    show();

    expect(await screen.findByText('Usuario')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pedidos' })).toBeNull();
  });

  it('with the setting off, a role given before can still be taken away', async () => {
    portal = { ...portal, requestsInDashboard: false, users: [{ ...LAURA, asksInDashboard: true }] };
    show();

    fireEvent.click(await screen.findByRole('button', { name: 'Usuario' }));

    await waitFor(() => expect(calls[0]?.body).toEqual({ asksInDashboard: false }));
  });
});
