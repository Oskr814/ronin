import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// The portal's requests, as the model keeps them (#838).
let requests: Array<Record<string, unknown>> = [];
vi.mock('@domains/model/requests/read.js', () => ({ listRequestRecords: async () => requests }));
const request = (over: Record<string, unknown> & { title: string }) => {
  const r = { number: requests.length + 1, repo: 'acme/app', app: 'backoffice', status: 'done', events: [], ...over };
  requests.push(r);

  return r as { number: number; title: string };
};

const { canSeeRelease, changesFor, unreadUpdates } = await import('../view.js');
const { saveUpdate } = await import('../store.js');
const { addDeploy } = await import('@domains/deploys/store.js');
import type { DeployRecord } from '@domains/deploys/types.js';
import type { PortalApp } from '../view.js';
import type { PortalUser } from '@domains/access/types.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The deploys and the updates are in the database (#831).
useTestDb([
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
]);

const ana = { id: 'ana', name: 'Ana', email: 'ana@example.com', grants: [], disabled: false, sessionVersion: 1, createdAt: '', createdBy: 'x' } as PortalUser;
const app = (a: string, name: string): PortalApp => ({ repo: 'acme/app', app: a, name });
const backoffice = app('backoffice', 'Backoffice');
const tienda = app('tienda', 'Shopping Cart');
const record = (tag: string, over: Partial<DeployRecord> = {}): DeployRecord => ({
  repo: 'acme/app',
  tag,
  prerelease: false,
  mode: 'all',
  base: null,
  sha: 'abc',
  url: '',
  changes: [],
  pedidos: [],
  by: 'persona',
  at: '2026-10-20T10:00:00.000Z',
  endedAt: '2026-10-20T10:10:00.000Z',
  state: 'deployed',
  ...over,
});

beforeEach(async () => {
  requests = [];
  await rm(config.portal.dataDir, { recursive: true, force: true });
});

describe('what a person sees in Novedades (#462)', () => {
  it('one list of the changes that went live, newest first: app, fix or not, screenshots, and what they asked for marked', async () => {
    request({ userId: 'ana', title: 'Filtrar por cliente', pr: 3 });
    request({ userId: 'ana', title: 'Un tablero de ventas', status: 'big', issue: { number: 40, url: '' } });
    await addDeploy(record('v1.0.2', { endedAt: '2026-10-22T10:00:00.000Z' }));
    await addDeploy(record('v1.0.1'));
    await addDeploy(record('v1.0.3', { state: 'running' }));
    await addDeploy(record('v1.0.4', { prerelease: true }));
    await saveUpdate({
      repo: 'acme/app',
      tag: 'v1.0.2',
      state: 'ready',
      attempts: 1,
      createdAt: '',
      title: 'Filtrar por cliente y un tablero de ventas',
      description: 'En Pedidos y en Inicio.',
      items: [
        { title: 'Corregir el total', text: 'Ya no suma dos veces.', app: 'tienda', pr: 6, section: 'correcciones' },
        { title: 'Filtrar por cliente', text: 'En Pedidos.', app: 'backoffice', pr: 3, section: 'nuevo', images: ['1-1.png'] },
        { title: 'El tablero de ventas', text: 'En Inicio.', app: 'backoffice', pr: 5, section: 'otros' },
      ],
      prIssues: { 5: [40] },
    });
    for (const tag of ['v1.0.1', 'v1.0.3', 'v1.0.4'])
      await saveUpdate({
        repo: 'acme/app',
        tag,
        state: 'ready',
        attempts: 1,
        createdAt: '',
        title: tag,
        items: [{ title: tag, text: 'x', app: 'backoffice', pr: null }],
        prIssues: {},
      });
    const now = new Date('2026-10-25T00:00:00.000Z');
    const seen = await changesFor(ana, [backoffice], [backoffice, tienda], now);
    const at = '2026-10-22T10:00:00.000Z';
    const bo = { app: 'backoffice', name: 'Backoffice', color: '#7c3aed' };
    expect(seen).toEqual([
      // By section, the fixes after what's new.
      {
        repo: 'acme/app',
        tag: 'v1.0.2',
        at,
        app: bo,
        title: 'Filtrar por cliente',
        text: 'En Pedidos.',
        fix: false,
        mine: true,
        images: ['/api/portal/updates/acme/app/v1.0.2/images/1-1.png'],
      },
      // Whole: an app they can't see is there too, with its badge.
      {
        repo: 'acme/app',
        tag: 'v1.0.2',
        at,
        app: { app: 'tienda', name: 'Shopping Cart', color: '#2563eb' },
        title: 'Corregir el total',
        text: 'Ya no suma dos veces.',
        fix: true,
        mine: false,
        images: [],
      },
      { repo: 'acme/app', tag: 'v1.0.2', at, app: bo, title: 'El tablero de ventas', text: 'En Inicio.', fix: false, mine: true, images: [] },
      { repo: 'acme/app', tag: 'v1.0.1', at: '2026-10-20T10:10:00.000Z', app: bo, title: 'v1.0.1', text: 'x', fix: false, mine: false, images: [] },
    ]);
    expect(await changesFor(ana, [], [backoffice], now)).toEqual([]);
    // Only another app's: not theirs to see, nor its screenshots.
    expect(await changesFor(ana, [{ ...backoffice, app: 'otra' }], [backoffice], now)).toEqual([]);
    expect(await canSeeRelease(ana, [backoffice], 'acme/app', 'v1.0.2')).toBe(true);
    expect(await canSeeRelease(ana, [{ ...backoffice, app: 'otra' }], 'acme/app', 'v1.0.2')).toBe(false);
    expect(await canSeeRelease(ana, [backoffice], 'acme/app', 'v1.0.3')).toBe(false);
  });

  it('the last two weeks, or the last few changes if fewer came out in them', async () => {
    await addDeploy(record('v1', { endedAt: '2026-09-01T10:00:00.000Z' }));
    await saveUpdate({
      repo: 'acme/app',
      tag: 'v1',
      state: 'ready',
      attempts: 1,
      createdAt: '',
      items: Array.from({ length: 20 }, (_, i) => ({ title: `viejo ${i}`, text: 'x', app: 'backoffice', pr: null })),
      prIssues: {},
    });
    await addDeploy(record('v2', { endedAt: '2026-10-20T10:00:00.000Z' }));
    await saveUpdate({
      repo: 'acme/app',
      tag: 'v2',
      state: 'ready',
      attempts: 1,
      createdAt: '',
      items: [{ title: 'reciente', text: 'x', app: 'backoffice', pr: null }],
      prIssues: {},
    });
    const shown = await changesFor(ana, [backoffice], [backoffice], new Date('2026-10-25T00:00:00.000Z'));
    expect(shown).toHaveLength(15);
    expect(shown[0].title).toBe('reciente');
    expect((await changesFor(ana, [backoffice], [backoffice], new Date('2026-12-25T00:00:00.000Z'))).length).toBe(15);
    await addDeploy(record('v3', { endedAt: '2026-10-21T10:00:00.000Z' }));
    await saveUpdate({
      repo: 'acme/app',
      tag: 'v3',
      state: 'ready',
      attempts: 1,
      createdAt: '',
      items: Array.from({ length: 16 }, (_, i) => ({ title: `nuevo ${i}`, text: 'x', app: 'backoffice', pr: null })),
      prIssues: {},
    });
    // 17 in the two weeks: all of them, and nothing older.
    expect((await changesFor(ana, [backoffice], [backoffice], new Date('2026-10-25T00:00:00.000Z'))).map((c) => c.tag)).toEqual([
      ...Array(16).fill('v3'),
      'v2',
    ]);
  });

  it('counts what came out since they last opened Novedades, or since their account was made', async () => {
    for (const [tag, endedAt] of [
      ['v1', '2026-10-20T10:00:00.000Z'],
      ['v2', '2026-10-22T10:00:00.000Z'],
      ['v3', '2026-10-24T10:00:00.000Z'],
    ]) {
      await addDeploy(record(tag, { endedAt }));
      await saveUpdate({
        repo: 'acme/app',
        tag,
        state: 'ready',
        attempts: 1,
        createdAt: '',
        items: [{ title: tag, text: 'x', app: 'backoffice', pr: null }],
        prIssues: {},
      });
    }
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-21T00:00:00.000Z' }, [backoffice])).toBe(2);
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-01T00:00:00.000Z', updatesSeenAt: '2026-10-23T00:00:00.000Z' }, [backoffice])).toBe(1);
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-01T00:00:00.000Z' }, [])).toBe(0);
  });

  it('without its entry, the requests it carried; and nothing when it carried none of their apps', async () => {
    const r = request({ userId: 'otra', title: 'El total visible', deployed: { tag: 'v1.0.1', at: '' } });
    await addDeploy(record('v1.0.1'));
    await addDeploy(record('v1.0.2'));
    expect(await changesFor(ana, [backoffice])).toMatchObject([{ tag: 'v1.0.1', title: r.title, fix: false, mine: false }]);
  });

  // Migration 0015 left an empty entry for each release from before Novedades.
  it('not the releases from before Novedades, even with requests they carried', async () => {
    request({ userId: 'ana', title: 'El total visible', deployed: { tag: 'v1.0.0', at: '' } });
    await addDeploy(record('v1.0.0'));
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.0', state: 'ready', attempts: 1, summaries: {}, items: [], prIssues: {}, createdAt: '' });
    expect(await changesFor(ana, [backoffice])).toEqual([]);
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-01T00:00:00.000Z' }, [backoffice])).toBe(0);
  });
});
