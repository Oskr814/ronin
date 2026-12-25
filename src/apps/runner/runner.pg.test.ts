import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { createTailnetHandler } from '@apps/api/http/tailnet.js';
import { dashboardApp } from '@apps/api/routes.js';

const at = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));

const { joinCommand, pauseCommand, runCommand, statusCommand } = await import('./commands.js');
const { centralUrl } = await import('./credential.js');

// A machine joining, end to end (#1340): the commands of scripts/runner.sh
// against the dashboard's listener and a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('a machine as a runner', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let server: Server;
  let url: string;
  let dir: string;

  const ask = (admin: boolean, path: string, body?: object) =>
    dashboardApp.request(
      `/api/settings/workspaces/${path}`,
      { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) },
      { session: { login: 'ana', token: '' }, access: { admin, repos: [] } } as never,
    );
  const add = async () => (await (await ask(true, 'tienda/runners', { name: 'taller', slots: 3 })).json()) as { added: { id: string; code: string } };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
    const handle = createTailnetHandler({ url: 'https://ronin.example.com', secret: 's'.repeat(32) } as never);
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await drop();
  });

  beforeEach(async () => {
    await db.deleteFrom('runners').execute();
    await db.deleteFrom('workspaces').execute();
    await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).execute();
    dir = await mkdtemp(join(tmpdir(), 'ronin-runner-'));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('joins with its code, says how it is, pauses, and is refused once removed', async () => {
    const { added } = await add();

    const said = [await joinCommand(dir, url, added.code), await pauseCommand(dir, true), await statusCommand(dir), await pauseCommand(dir, false)];
    const removed = await ask(true, `tienda/runners/${added.id}/remove`, {});
    const after = await statusCommand(dir).catch((e: Error) => e.message);

    expect(said).toEqual([
      'Listo: esta máquina es el runner taller de Tienda.',
      'taller: en pausa desde esta máquina.',
      'taller, runner de Tienda: conectado, en pausa desde esta máquina. Turnos: 3.',
      'taller: en marcha.',
    ]);
    expect((await stat(join(dir, 'runner.json'))).mode & 0o777).toBe(0o600);
    expect(removed.status).toBe(200);
    expect(after).toContain('ya no está en ronin');
  });

  it('keeps beating until it is told to stop', async () => {
    const { added } = await add();
    await joinCommand(dir, url, added.code);
    await db.updateTable('runners').set({ last_seen_at: null }).execute();
    const stop = new AbortController();

    const running = runCommand(dir, stop.signal, { every: 20 });
    await vi.waitFor(async () => expect((await db.selectFrom('runners').select('last_seen_at').executeTakeFirstOrThrow()).last_seen_at).not.toBeNull());
    stop.abort();

    await expect(running).resolves.toBeUndefined();
  });

  it('hears the version of its central node, and asks its machine for it', async () => {
    const updates = join(dir, 'updates');
    await mkdir(join(updates, 'inbox'), { recursive: true });
    await writeFile(join(updates, 'enabled'), '');
    const { added } = await add();
    await joinCommand(dir, url, added.code);
    Object.assign(config, { version: 'v2026.12.27-1' });
    const stop = new AbortController();

    const running = runCommand(dir, stop.signal, { every: 20, claimMs: 20, updatesDir: updates, version: 'v2026.12.25-2' });
    await vi.waitFor(async () => expect(await readFile(join(updates, 'inbox', 'request'), 'utf8')).toContain('v2026.12.27-1'));
    const { runners } = (await (await ask(true, 'tienda/runners')).json()) as { runners: object[] };
    stop.abort();
    await running;
    Object.assign(config, { version: null });

    expect(runners[0]).toMatchObject({ behind: true, machine: { version: 'v2026.12.25-2', follows: true } });
  });

  it('refuses a machine whose ronin speaks another version, and says which one it has to go to', async () => {
    Object.assign(config, { version: 'v2026.12.27-1' });
    const machine = { cores: 1, cpu: 0, memUsedBytes: 0, memTotalBytes: 1, diskFreeBytes: 1 };

    const res = await fetch(`${url}/api/runners/beat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ protocol: 0, machine }),
    });
    const said = (await res.json()) as { error: string; version: string };
    Object.assign(config, { version: null });

    expect(res.status).toBe(426);
    expect(said.error).toContain('falta actualizar el runner');
    expect(said.version).toBe('v2026.12.27-1');
  });

  it('shows the runners to admins only', async () => {
    const statuses = [(await ask(false, 'tienda/runners')).status, (await ask(false, 'tienda/runners', { name: 'x', slots: 1 })).status];

    expect(statuses).toEqual([403, 403]);
  });

  it('only goes to an https address, or to this same machine', () => {
    expect(centralUrl('https://ronin.example.com:8443/ajustes')).toBe('https://ronin.example.com:8443');
    expect(centralUrl('http://localhost:3940')).toBe('http://localhost:3940');
    expect(() => centralUrl('http://ronin.example.com')).toThrow('https://');
    expect(() => centralUrl('ronin')).toThrow('no sirve');
  });
});
