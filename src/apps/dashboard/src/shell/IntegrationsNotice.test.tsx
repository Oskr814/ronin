// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { IntegrationsNotice } from './IntegrationsNotice.js';
import { S } from './state.js';

const snap = (admin: boolean, integrations: unknown) => testSnapshot({ access: { admin, repos: [] }, integrations } as never);

afterEach(() => {
  cleanup();
  resetShell();
  Object.assign(S, { page: null });
  S.aj.sec = 'perfil';
  S.aj.integration = null;
  S.aj.workspace = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// #501: above every page while the workspace lacks one of its integrations.
describe('the notice of the missing integrations', () => {
  it('says what is missing, and takes an admin to Integraciones', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const push = vi.spyOn(history, 'pushState');

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: false, missing: ['issues', 'agent'] }) });
    fireEvent.click(screen.getByText('Ir a Integraciones'));

    expect(screen.getByRole('status').textContent).toBe('ronin no toma trabajo. Falta elegir la integración de issues y conectar un agente.Ir a Integraciones');
    expect(S.aj.sec).toBe('integraciones');
    expect(push).toHaveBeenCalled();
  });

  it("takes an admin straight to the integration's page when only that is missing", () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const push = vi.spyOn(history, 'pushState');

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: false, missing: ['agent'] }) });
    fireEvent.click(screen.getByText('Ir a Integraciones'));

    expect([S.aj.sec, S.aj.integration]).toEqual(['integraciones', 'claude']);
    expect(push).toHaveBeenLastCalledWith(null, '', '/ajustes/integraciones/claude');
  });

  it('with more than one workspace, says which takes no work and takes an admin to its Integraciones', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const push = vi.spyOn(history, 'pushState');
    const workspaces = [
      { slug: 'default', name: 'Northwind', repos: ['acme/tienda'], ready: true, missing: [] },
      { slug: 'contoso', name: 'Contoso', repos: ['acme/web'], ready: false, missing: ['agent'] },
    ];

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: false, missing: ['agent'], workspaces }) });
    fireEvent.click(screen.getByText('Ir a Integraciones'));

    expect(screen.getByRole('status').textContent).toBe('ronin no toma trabajo en Contoso. Falta conectar un agente.Ir a Integraciones');
    expect([S.aj.integration, S.aj.workspace]).toEqual(['claude', 'contoso']);
    expect(push).toHaveBeenLastCalledWith(null, '', '/ajustes/integraciones/claude?w=contoso');
  });

  it('tells the rest whom to ask, and is not there once ronin has them all', () => {
    showPage(<IntegrationsNotice />, { snap: snap(false, { ready: false, missing: ['issues'] }) });
    expect(screen.getByRole('status').textContent).toContain('Un administrador lo hace en Ajustes → Integraciones.');
    expect(screen.queryByText('Ir a Integraciones')).toBeNull();
    cleanup();

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: true, missing: [] }) });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
