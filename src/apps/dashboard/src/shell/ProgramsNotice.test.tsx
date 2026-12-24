// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Program } from '@apps/dashboard/src/pages/settings/components/Integrations/Program.js';
import { ChangeContext } from '@apps/dashboard/src/pages/settings/parts.js';
import { ProgramsNotice } from './ProgramsNotice.js';

// An agent's program that isn't there (#1381): the notice above every page,
// and its section on the agent's page.

const MB = 1e6;
const PROGRAM = {
  kind: 'claude',
  name: 'Claude Code',
  version: '2.1.304',
  page: 'https://www.npmjs.com/package/@anthropic-ai/claude-code/v/2.1.304',
  bytes: 130 * MB,
  step: 'missing',
  got: 0,
  elapsedMs: 0,
  quietMs: 0,
  auto: false,
  why: null,
  retryAt: null,
  used: false,
  waiting: 0,
};
const calls: string[] = [];

function serve(over: Partial<Record<keyof typeof PROGRAM, unknown>> | null) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') calls.push(path);
    return Response.json({ programs: over ? [{ ...PROGRAM, ...over }] : [] });
  });
}
const section = (
  <ChangeContext.Provider value={(run) => run()}>
    <Program kind="claude" />
  </ChangeContext.Provider>
);
const snap = (admin = true) => testSnapshot({ access: { admin, repos: [] } } as never);

afterEach(() => {
  cleanup();
  resetShell();
  calls.length = 0;
  vi.unstubAllGlobals();
});

describe('the notice of a program that is being updated', () => {
  it('says how many tasks wait and how long is left', async () => {
    serve({ step: 'installing', used: true, waiting: 3, got: 26 * MB, elapsedMs: 30_000 });

    showPage(<ProgramsNotice />, { snap: snap() });

    expect((await screen.findByRole('status')).textContent).toBe('Actualizando Claude Code. 3 tareas empiezan al terminar.quedan 2 min');
  });

  it('says why it failed, and only an admin tries again', async () => {
    const retryAt = new Date(Date.now() + 3.5 * 60_000).toISOString();
    serve({ step: 'failed', used: true, waiting: 1, why: 'No hay conexión con registry.npmjs.org.', retryAt });

    showPage(<ProgramsNotice />, { snap: snap() });
    fireEvent.click(await screen.findByText('Volver a intentar'));
    const said = screen.getByRole('status').textContent;
    cleanup();
    showPage(<ProgramsNotice />, { snap: snap(false) });
    await screen.findByRole('status');

    expect(said).toBe(
      'No se pudo actualizar Claude Code. No hay conexión con registry.npmjs.org. 1 tarea espera. Se vuelve a intentar solo en 4 min.Volver a intentar',
    );
    expect(calls).toEqual(['/api/programs/claude/install']);
    expect(screen.queryByText('Volver a intentar')).toBeNull();
  });

  it('is not there for an agent nobody uses', async () => {
    serve({ step: 'missing' });

    showPage(
      <>
        <ProgramsNotice />
        <Program kind="claude" />
      </>,
      { snap: snap() },
    );
    await screen.findByText('Hace falta instalar Claude Code');

    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe("the program on its agent's page", () => {
  it('says what is installed, with its page on npm, and installs only when asked', async () => {
    serve({ step: 'missing' });

    showPage(section, { snap: snap() });
    const link = (await screen.findByText('Ver en npm')) as HTMLAnchorElement;
    const before = [...calls];
    fireEvent.click(screen.getByText('Instalar'));

    expect(link.parentElement!.textContent).toBe('Versión 2.1.304 · 130 MB · Ver en npm');
    expect(link.href).toBe(PROGRAM.page);
    expect(before).toEqual([]);
    await vi.waitFor(() => expect(calls).toEqual(['/api/programs/claude/install']));
  });

  it('shows how it goes, and can be cancelled if a person asked for it', async () => {
    serve({ step: 'installing', got: 65 * MB, elapsedMs: 30_000 });

    showPage(section, { snap: snap() });
    const bar = await screen.findByRole('progressbar');
    fireEvent.click(screen.getByText('Cancelar'));

    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText('65 de 130 MB · quedan 30 s')).toBeTruthy();
    await vi.waitFor(() => expect(calls).toEqual(['/api/programs/claude/cancel']));
  });

  it('is not there where ronin does not install it', async () => {
    serve(null);

    showPage(section, { snap: snap() });
    await new Promise((done) => setTimeout(done, 20));

    expect(screen.queryByText('Instalación')).toBeNull();
  });
});
