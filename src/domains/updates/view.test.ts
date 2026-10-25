import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { unreadUpdates, updateFor, updatesFor } = await import('./view.js');
const { saveUpdate } = await import('./store.js');
const { addDeploy } = await import('../deploys/store.js');
const { createRequest, updateRequest } = await import('../portal/requests.js');
import type { DeployRecord } from '../deploys/store.js';
import type { PortalUser } from '../portal/accounts.js';
import type { PortalApp } from '../portal/apps.js';

const ana = { id: 'ana', name: 'Ana', email: 'ana@example.com', grants: [], disabled: false, sessionVersion: 1, createdAt: '', createdBy: 'x' } as PortalUser;
const app = (a: string, name: string): PortalApp => ({ repo: 'acme/app', org: 'Acme', app: a, name });
const backoffice = app('backoffice', 'Backoffice');
const tienda = app('tienda', 'Shopping Cart');
const record = (tag: string, over: Partial<DeployRecord> = {}): DeployRecord => ({ repo: 'acme/app', tag, prerelease: false, mode: 'all', base: null, sha: 'abc', url: '', changes: [], pedidos: [], by: 'persona', at: '2026-10-20T10:00:00Z', endedAt: '2026-10-20T10:10:00Z', state: 'deployed', ...over });

beforeEach(async () => {
  for (const dir of [config.portal.dataDir, config.deploys.dataDir]) await rm(dir, { recursive: true, force: true });
});

describe('what a person sees in Novedades (#462)', () => {
  it('the live updates of their apps, whole, newest first: headline, badges, sections, screenshots, and what they asked for marked', async () => {
    const small = await createRequest({ userId: 'ana', repo: 'acme/app', app: 'backoffice', text: 'Filtrar por cliente', images: [] });
    await updateRequest(small.number, (r) => { r.pr = 3; });
    const big = await createRequest({ userId: 'ana', repo: 'acme/app', app: 'backoffice', text: 'Un tablero de ventas', images: [] });
    await updateRequest(big.number, (r) => { r.issue = { number: 40, url: '' } as never; });
    await addDeploy(record('v1.0.2', { endedAt: '2026-10-22T10:00:00Z' }));
    await addDeploy(record('v1.0.1'));
    await addDeploy(record('v1.0.3', { state: 'running' }));
    await addDeploy(record('v1.0.4', { prerelease: true }));
    await saveUpdate({
      repo: 'acme/app', tag: 'v1.0.2', state: 'ready', attempts: 1, createdAt: '',
      title: 'Filtrar por cliente y un tablero de ventas', description: 'En Pedidos y en Inicio.',
      items: [
        { title: 'Filtrar por cliente', text: 'En Pedidos.', app: 'backoffice', pr: 3, section: 'nuevo', images: ['1-1.png'] },
        { title: 'Corregir el total', text: 'Ya no suma dos veces.', app: 'tienda', pr: 6, section: 'correcciones' },
        { title: 'El tablero de ventas', text: 'En Inicio.', app: 'backoffice', pr: 5, section: 'nuevo' },
      ],
      prIssues: { 5: [40] },
    });
    for (const tag of ['v1.0.1', 'v1.0.3', 'v1.0.4']) await saveUpdate({ repo: 'acme/app', tag, state: 'ready', attempts: 1, createdAt: '', title: tag, items: [{ title: tag, text: 'x', app: 'backoffice', pr: null }], prIssues: {} });
    const seen = await updatesFor(ana, [backoffice], [backoffice, tienda]);
    expect(seen.map((u) => u.tag)).toEqual(['v1.0.2', 'v1.0.1']);
    expect(seen[0]).toEqual({
      repo: 'acme/app', tag: 'v1.0.2', at: '2026-10-22T10:00:00Z', written: true, mine: 2,
      title: 'Filtrar por cliente y un tablero de ventas', description: 'En Pedidos y en Inicio.',
      apps: [{ app: 'backoffice', name: 'Backoffice', color: '#7c3aed' }, { app: 'tienda', name: 'Shopping Cart', color: '#2563eb' }],
      sections: [
        { section: 'nuevo', items: [
          { title: 'Filtrar por cliente', text: 'En Pedidos.', app: 'backoffice', mine: true, images: ['/api/portal/updates/acme/app/v1.0.2/images/1-1.png'] },
          { title: 'El tablero de ventas', text: 'En Inicio.', app: 'backoffice', mine: true, images: [] },
        ] },
        // Whole: an app they can't see is there too, with its badge.
        { section: 'correcciones', items: [{ title: 'Corregir el total', text: 'Ya no suma dos veces.', app: 'tienda', mine: false, images: [] }] },
      ],
    });
    // An entry from before the old changelog's format: its first item and its summaries.
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.1', state: 'ready', attempts: 1, createdAt: '', summaries: { backoffice: 'Algo nuevo.' }, items: [{ title: 'Un cambio', text: 'x', app: 'backoffice', pr: null }], prIssues: {} });
    expect(await updateFor(ana, [backoffice], 'acme/app', 'v1.0.1')).toMatchObject({ title: 'Un cambio', description: 'Algo nuevo.', sections: [{ section: 'nuevo' }] });
    expect(await updateFor(ana, [backoffice], 'acme/app', 'v1.0.3')).toBeNull();
    expect(await updateFor(ana, [], 'acme/app', 'v1.0.2')).toBeNull();
    // Only another app's: not theirs to see.
    expect(await updateFor(ana, [{ ...backoffice, app: 'otra' }], 'acme/app', 'v1.0.2')).toBeNull();
  });

  it('counts what came out since they last opened Novedades, or since their account was made', async () => {
    for (const [tag, endedAt] of [['v1', '2026-10-20T10:00:00Z'], ['v2', '2026-10-22T10:00:00Z'], ['v3', '2026-10-24T10:00:00Z']]) {
      await addDeploy(record(tag, { endedAt }));
      await saveUpdate({ repo: 'acme/app', tag, state: 'ready', attempts: 1, createdAt: '', items: [{ title: tag, text: 'x', app: 'backoffice', pr: null }], prIssues: {} });
    }
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-21T00:00:00Z' }, [backoffice])).toBe(2);
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-01T00:00:00Z', updatesSeenAt: '2026-10-23T00:00:00Z' }, [backoffice])).toBe(1);
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-01T00:00:00Z' }, [])).toBe(0);
  });

  it('without its entry, the requests it carried; and nothing when it carried none of their apps', async () => {
    const r = await createRequest({ userId: 'otra', repo: 'acme/app', app: 'backoffice', text: 'El total visible', images: [] });
    await updateRequest(r.number, (x) => { x.deployed = { tag: 'v1.0.1', at: '' }; });
    await addDeploy(record('v1.0.1'));
    await addDeploy(record('v1.0.2'));
    expect(await updateFor(ana, [backoffice], 'acme/app', 'v1.0.1')).toMatchObject({ written: false, mine: 0, title: 'Actualización v1.0.1', sections: [{ section: 'nuevo', items: [{ title: r.title, mine: false }] }] });
    expect(await updateFor(ana, [backoffice], 'acme/app', 'v1.0.2')).toBeNull();
  });

  // Migration 0015 left an empty entry for each release from before Novedades.
  it('not the releases from before Novedades, even with requests they carried', async () => {
    const r = await createRequest({ userId: 'ana', repo: 'acme/app', app: 'backoffice', text: 'El total visible', images: [] });
    await updateRequest(r.number, (x) => { x.deployed = { tag: 'v1.0.0', at: '' }; });
    await addDeploy(record('v1.0.0'));
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.0', state: 'ready', attempts: 1, summaries: {}, items: [], prIssues: {}, createdAt: '' });
    expect(await updatesFor(ana, [backoffice])).toEqual([]);
    expect(await unreadUpdates({ ...ana, createdAt: '2026-10-01T00:00:00Z' }, [backoffice])).toBe(0);
  });
});
