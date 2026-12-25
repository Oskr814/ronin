// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Version } from '@apps/dashboard/src/pages/settings/components/Version/Version.js';
import { S } from '../state.js';
import { WorkspaceMenu } from '../WorkspaceMenu.js';
import { daysAgo } from './query.js';

// The notice of a new version (#1357): its badge and what comes out of it,
// its place in the menu, and Instalación → Versión.

const release = (version: string, over: object = {}) => ({
  version,
  publishedAt: '2026-12-27T12:00:00Z',
  url: `https://github.com/Oskr814/ronin/releases/tag/${version}`,
  news: ['Delegar varios issues de un épico'],
  fixes: 2,
  byHand: [],
  ...over,
});
const NEW = 'v2026.12.27-1';
const DATA = {
  installed: 'v2026.12.25-2',
  pending: [release(NEW)],
  latest: NEW,
  checkedAt: '2026-12-28T11:00:00Z',
  failed: false,
  seen: null as string | null,
  command: 'scripts/deploy.sh --version latest',
  server: true,
};
const MANY = [1, 2, 3, 4, 5, 6].map((n) => release(`v2026.12.27-${7 - n}`));
const posts: Array<{ path: string; body: unknown }> = [];

const show = (page: React.ReactNode, over: Partial<typeof DATA> = {}, admin = true) =>
  showPage(page, { snap: testSnapshot({ access: { admin, repos: [] } } as never), data: [[['version'], { ...DATA, ...over }]] });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const popover = () => screen.queryByRole('status')?.textContent ?? null;
const trigger = () => document.querySelector('#ws-trigger')!;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z') });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });

    return Response.json(DATA);
  });
});
afterEach(() => {
  cleanup();
  resetShell();
  Object.assign(S, { page: null, rail: false, m: 'list' });
  S.aj.sec = 'perfil';
  posts.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the notice of a new version', () => {
  it('comes out of its badge, and is told once', () => {
    show(<WorkspaceMenu />);

    const early = popover();
    wait(1_000);
    const shown = popover();
    fireEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
    wait(1);

    expect(early).toBeNull();
    expect(shown).toContain(`La versión ${NEW} ya se puede instalar.`);
    expect(popover()).toBeNull();
    expect(posts).toEqual([{ path: '/api/version/seen', body: { version: NEW } }]);
    expect(document.querySelector('.up-badge')).not.toBeNull();
  });

  it('does not come out again for who was told, but the badge and the menu stay', () => {
    show(<WorkspaceMenu />, { seen: NEW });

    wait(2_000);
    const out = popover();
    fireEvent.click(trigger());

    expect(out).toBeNull();
    expect(trigger().getAttribute('aria-label')).toContain('Actualización disponible');
    expect(screen.getByRole('menuitem', { name: /Actualización disponible/ }).textContent).toContain(NEW);
  });

  it('counts opening the menu as told', () => {
    show(<WorkspaceMenu />);

    fireEvent.click(trigger());
    wait(2_000);

    expect(posts).toEqual([{ path: '/api/version/seen', body: { version: NEW } }]);
  });

  it('stays for later while the sidebar is folded', () => {
    S.rail = true;
    show(<WorkspaceMenu />);
    wait(1_000);

    fireEvent.mouseDown(document.body);

    expect(posts).toEqual([]);
  });

  it('says how many are pending from five on', () => {
    show(<WorkspaceMenu />, { pending: MANY });

    wait(1_000);

    expect(popover()).toContain('6 actualizaciones pendientes');
    expect(popover()).toContain('Esta instalación sigue en v2026.12.25-2, de hace 3 días.');
  });

  it('is nothing without a new version, nor for who cannot update', () => {
    show(<WorkspaceMenu />, { pending: [] });
    const upToDate = document.querySelector('.up-badge');
    cleanup();
    resetShell();

    showPage(<WorkspaceMenu />, { snap: testSnapshot({ access: { admin: false, repos: [] } } as never) });
    wait(2_000);

    expect(upToDate).toBeNull();
    expect(document.querySelector('.up-badge')).toBeNull();
  });
});

describe('Instalación → Versión', () => {
  const text = () => document.querySelector('.aj-sec')!.textContent;

  it('says what the new one brings and the command that installs it', () => {
    show(<Version />, { pending: [release(NEW, { byHand: [{ title: 'El puerto cambia', url: 'https://github.com/Oskr814/ronin/pull/9' }] })] });

    expect(text()).toContain(`Versión nueva: ${NEW}Publicada ayer · tienes v2026.12.25-2`);
    expect(text()).toContain('Delegar varios issues de un épico2 arreglos');
    expect(text()).toContain('scripts/deploy.sh --version latest');
    expect(screen.getByRole('link', { name: 'El puerto cambia' })).toBeTruthy();
  });

  it('goes straight to the last one with many pending', () => {
    show(<Version />, { pending: MANY });

    expect(text()).toContain('Se pasa directo a v2026.12.27-6');
    expect(text()).toContain('3 más6 arreglos');
  });

  it('says it is up to date, and since when it knows', () => {
    show(<Version />, { pending: [], installed: NEW });

    expect(text()).toContain(`Al día${NEW} · comprobado hace 1h`);
    expect(screen.getByRole('button', { name: 'Comprobar ahora' })).toBeTruthy();
  });

  it('tells an image built on the machine from a published one', () => {
    show(<Version />, { installed: null as never, pending: [] });

    expect(text()).toContain(`Construida en esta máquinaÚltima versión publicada: ${NEW}`);
  });
});

it('counts the days by the calendar', () => {
  const now = new Date(2026, 11, 28, 0, 30);

  expect(daysAgo(new Date(2026, 11, 27, 23, 50).toISOString(), now)).toBe('ayer');
  expect(daysAgo(new Date(2026, 11, 28, 0, 10).toISOString(), now)).toBe('hoy');
});
