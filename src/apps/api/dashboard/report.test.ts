import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => ({ reports: '' }));
const launched: Array<{ repo: string; id: string }> = [];
vi.mock('@platform/config/config.js', async (original) => {
  const { config } = await original<typeof import('@platform/config/config.js')>();

  return {
    ...(await original<typeof import('@platform/config/config.js')>()),
    config: new Proxy(config, { get: (target, key) => (key === 'reportsDir' ? dir.reports : Reflect.get(target, key)) }),
  };
});
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }] }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: never) => launched.push(request) }));
vi.mock('@domains/access/my-accounts.js', () => ({ connectedGithubToken: async () => null }));
const { reportRoutes } = await import('./report.js');
const { keepResult, readKept } = await import('@domains/report/store.js');

dir.reports = mkdtempSync(join(tmpdir(), 'reports-'));
afterAll(() => rmSync(dir.reports, { recursive: true, force: true }));
beforeEach(() => void (launched.length = 0));

const perms = (acciones: boolean) => ({ notas: false, aprobar: false, acciones, desplegar: false });
const call = (path: string, json?: unknown, login = 'ana', may = true) =>
  reportRoutes().request(
    path,
    json === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) },
    {
      session: { login, token: 't' },
      access: { admin: false, repos: [{ repo: 'northwind/shoppingcart', role: 'miembro', perms: perms(may) }] },
    } as never,
  );
const proposal = { title: 'a', steps: 'b', cause: '' };

// /api/report: the agent's proposal, from the API to the runner and back.
describe('the report routes', () => {
  it('gives the proposal once, only to who asked for it, and keeps nothing after', async () => {
    const { id } = await (await call('/proposal', { text: `falla con ghp_${'a'.repeat(36)}`, page: 'item' })).json();
    const waiting = await (await call(`/proposal/${id}`)).json();
    const kept = await readKept(id);
    await keepResult(id, { state: 'done', proposal });
    const other = await (await call(`/proposal/${id}`, undefined, 'beto')).json();
    const mine = await (await call(`/proposal/${id}`)).json();

    expect(launched).toEqual([{ repo: 'northwind/shoppingcart', id }]);
    expect(kept?.request.text).toBe('falla con [redacted]');
    expect([waiting, other, mine]).toEqual([{ state: 'working' }, { state: 'none' }, { state: 'done', proposal }]);
    expect(await readKept(id)).toBeNull();
  });

  it('asks no agent for who may not give it work', async () => {
    const answer = await (await call('/proposal', { text: 'falla', page: 'today' }, 'ana', false)).json();

    expect(answer).toEqual({ id: null });
    expect(launched).toEqual([]);
  });

  it('refuses an empty text, a page that does not exist and an id that is a path', async () => {
    const empty = await call('/proposal', { text: '  ', page: 'item' });
    const page = await call('/proposal', { text: 'falla', page: '/etc' });
    const path = await (await call('/proposal/..%2F..%2Fpasswd')).json();

    expect([empty.status, page.status]).toEqual([400, 400]);
    expect(path).toEqual({ state: 'none' });
  });
});
