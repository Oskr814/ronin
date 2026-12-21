// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { IntegrationsNotice } from './IntegrationsNotice.js';
import { LevelsNotice } from './LevelsNotice.js';
import { S } from './state.js';

// The dashboard is in a workspace (#662: none is the default one).
const snap = (admin: boolean, integrations: unknown) =>
  testSnapshot({ access: { admin, repos: [] }, integrations, workspaces: { current: 'default', list: [] } } as never);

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
    fireEvent.click(screen.getByText('Configurar'));

    expect(screen.getByRole('status').textContent).toBe('ronin no toma trabajo. Falta elegir la integración de issues y conectar un agente.Configurar');
    expect([S.aj.sec, S.aj.workspace]).toEqual(['workspaces', 'default']);
    expect(push).toHaveBeenCalled();
  });

  // #662: before the first workspace, the notice says to create it.
  it('without any workspace, says to create the first one, and takes an admin to Workspaces', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: false, missing: ['code', 'issues', 'agent'], workspaces: [], none: true }) });
    fireEvent.click(screen.getByText('Crear workspace'));

    expect(screen.getByRole('status').textContent).toContain('Todavía no hay un workspace');
    expect([S.aj.sec, S.aj.workspace]).toEqual(['workspaces', null]);
  });

  it("takes an admin straight to the integration's page when only that is missing", () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const push = vi.spyOn(history, 'pushState');

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: false, missing: ['agent'] }) });
    fireEvent.click(screen.getByText('Configurar'));

    expect([S.aj.sec, S.aj.workspace, S.aj.integration]).toEqual(['workspaces', 'default', 'claude']);
    expect(push).toHaveBeenLastCalledWith(null, '', '/ajustes/workspaces/default/claude');
  });

  it('with more than one workspace, says which takes no work and takes an admin to its Integraciones', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const push = vi.spyOn(history, 'pushState');
    const workspaces = [
      { slug: 'default', name: 'Northwind', repos: ['acme/tienda'], ready: true, missing: [] },
      { slug: 'contoso', name: 'Contoso', repos: ['acme/web'], ready: false, missing: ['agent'] },
    ];

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: false, missing: ['agent'], workspaces }) });
    fireEvent.click(screen.getByText('Configurar'));

    expect(screen.getByRole('status').textContent).toBe('ronin no toma trabajo en Contoso. Falta conectar un agente.Configurar');
    expect([S.aj.workspace, S.aj.integration]).toEqual(['contoso', 'claude']);
    expect(push).toHaveBeenLastCalledWith(null, '', '/ajustes/workspaces/contoso/claude');
  });

  it('tells the rest whom to ask, and is not there once ronin has them all', () => {
    showPage(<IntegrationsNotice />, { snap: snap(false, { ready: false, missing: ['issues'] }) });
    expect(screen.getByRole('status').textContent).toContain('Un administrador lo hace en Ajustes → Workspaces.');
    expect(screen.queryByText('Configurar')).toBeNull();
    cleanup();

    showPage(<IntegrationsNotice />, { snap: snap(true, { ready: true, missing: [] }) });
    expect(screen.queryByRole('status')).toBeNull();
  });
});

// #1137: a level whose model is gone from its account waits; the rest go on.
describe('the notice of the levels that wait', () => {
  const waiting = (admin: boolean) =>
    snap(admin, {
      ready: true,
      missing: [],
      workspaces: [
        {
          slug: 'web',
          name: 'Web',
          repos: [],
          ready: true,
          missing: [],
          waiting: [{ level: 'advanced', model: 'gpt-grande', integration: 'codex', account: 'personal' }],
        },
      ],
    });

  it('says which tasks wait and why, and takes an admin to Agente y modelos', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.spyOn(history, 'pushState');

    showPage(<LevelsNotice />, { snap: waiting(true) });
    fireEvent.click(screen.getByText('Elegir otro modelo'));

    expect(screen.getByRole('status').textContent).toBe(
      'Las tareas de nivel Avanzado esperan en Web: gpt-grande ya no está en la cuenta de Codex. Las demás siguen.Elegir otro modelo',
    );
    expect([S.aj.sec, S.aj.workspace, S.aj.integration]).toEqual(['workspaces', 'web', 'modelos']);
  });

  it('tells the rest whom to ask', () => {
    showPage(<LevelsNotice />, { snap: waiting(false) });

    expect(screen.getByRole('status').textContent).toContain('Un administrador elige otro modelo en Ajustes → Workspaces → Agente y modelos.');
    expect(screen.queryByText('Elegir otro modelo')).toBeNull();
  });
});
