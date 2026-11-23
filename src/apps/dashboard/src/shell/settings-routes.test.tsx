// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { openPortalPath, openSettings, S } from './state.js';

afterEach(() => {
  cleanup();
  resetShell();
  Object.assign(S, { page: null });
  Object.assign(S.aj, { sec: 'perfil', workspace: null, integration: null });
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

// #501: each workspace has its integrations on its page; Integraciones was a
// section of its own, and its addresses still arrive.
describe('the addresses of the workspaces', () => {
  const admin = () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    showPage(<div />, { snap: testSnapshot({ access: { admin: true, repos: [] }, workspaces: { current: 'default', list: [] } } as never) });
  };

  it('opens a workspace, and one of its integrations', () => {
    admin();

    openSettings('workspaces', 'contoso/github');

    expect([S.aj.sec, S.aj.workspace, S.aj.integration, location.pathname]).toEqual(['workspaces', 'contoso', 'github', '/ajustes/workspaces/contoso/github']);
  });

  it('takes the addresses of Integraciones, and of the sections before it, to the workspace', () => {
    admin();
    const at = (path: string) => {
      history.replaceState(null, '', path);
      openPortalPath();
      return location.pathname;
    };

    expect([
      at('/ajustes/integraciones'),
      at('/ajustes/integraciones/github?w=contoso'),
      at('/ajustes/cuentas'),
      at('/ajustes/workspaces/contoso/claude'),
    ]).toEqual([
      '/ajustes/workspaces/default',
      '/ajustes/workspaces/contoso/github',
      '/ajustes/workspaces/default/claude',
      '/ajustes/workspaces/contoso/claude',
    ]);
  });
});
