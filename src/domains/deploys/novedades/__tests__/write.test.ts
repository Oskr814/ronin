import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
// The repo's code host, with the release's pull requests: the fake integration (#970).
let host: FakeHost;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => host.repoCode() }));
const notifyBlocker = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ notifyBlocker: (...args: unknown[]) => notifyBlocker(...args), sendMail: vi.fn() }));
const announceUpdate = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../announce.js', () => ({ announceUpdate: (...args: unknown[]) => announceUpdate(...args) }));
const recordFoundReleases = vi.fn(async (..._args: unknown[]) => 0);
vi.mock('@domains/deploys/deploy.js', () => ({ recordFoundReleases: (...args: unknown[]) => recordFoundReleases(...args) }));

const gate = vi.hoisted(() => ({ wait: null as unknown }));
vi.mock('@platform/quotas/gate.js', async () => {
  const { AgentQuotaError } = await import('@platform/agents/errors.js');
  return { quotaWait: async () => gate.wait, isQuotaWait: (e: unknown) => e instanceof AgentQuotaError, logQuotaWait: () => {} };
});

const { parseUpdate, updatesToWrite, writeUpdate } = await import('../write.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');
const { getUpdate, saveUpdate, updateMediaDir } = await import('../store.js');
const { addDeploy } = await import('@domains/deploys/store.js');
import type { DeployRecord } from '@domains/deploys/types.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { FakeHost } from '@domains/deploys/__tests__/fake-host.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
useTestDb([
  'portal_requests',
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

const entry: RepoEntry = {
  productRepo: 'acme/app',
  productRepoPath: '/nope',
  deploy: {},
  portal: { name: 'Acme', apps: { backoffice: { name: 'Backoffice' }, tienda: { name: 'Tienda', description: 'La tienda' } } },
};
const record = (over: Partial<DeployRecord> = {}): DeployRecord => ({
  repo: 'acme/app',
  tag: 'v1.0.1',
  prerelease: false,
  mode: 'all',
  base: 'v1.0.0',
  sha: 'abc',
  url: '',
  changes: [
    { pr: 3, subject: 'feat: filtros (#3)' },
    { pr: 4, subject: 'chore: deps (#4)' },
  ],
  pedidos: [],
  by: 'persona',
  at: new Date().toISOString(),
  state: 'running',
  ...over,
});
const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo(entry, fn);
const OUTPUT = {
  titulo: 'Filtrar los pedidos por cliente',
  descripcion: 'En Pedidos, un filtro nuevo por cliente.',
  items: [
    {
      app: 'backoffice',
      pr: 3,
      seccion: 'nuevo',
      titulo: 'Filtrar por cliente',
      texto: 'En Pedidos, arriba.',
      imagenes: ['https://github.com/user-attachments/assets/abc-1', 'https://evil.example/x.png'],
    },
    { app: 'otra', pr: 3, seccion: 'nuevo', titulo: 'x', texto: 'y' },
    { app: 'tienda', pr: 99, seccion: 'raro', titulo: 'Un PR que no está', texto: 'Sin PR.' },
    { app: 'tienda', titulo: 'sin texto' },
  ],
};

beforeEach(async () => {
  vi.clearAllMocks();
  gate.wait = null;
  await rm(config.portal.dataDir, { recursive: true, force: true });
  // #3 is part of #40; #4 names no issue.
  host = new FakeHost();
  await host.merged(3, 'feat: filtros', 'm3', 'Parte de #40');
  await host.merged(4, 'chore: deps', 'm4');
});

describe('a release’s entry in Novedades (#462)', () => {
  it('keeps only what has a usable shape: apps of the portal, PRs of the release, the old changelog’s sections', () => {
    expect(parseUpdate(JSON.stringify(OUTPUT), ['backoffice', 'tienda'], [3, 4])).toEqual({
      title: 'Filtrar los pedidos por cliente',
      description: 'En Pedidos, un filtro nuevo por cliente.',
      items: [
        {
          title: 'Filtrar por cliente',
          text: 'En Pedidos, arriba.',
          app: 'backoffice',
          pr: 3,
          section: 'nuevo',
          imageUrls: ['https://github.com/user-attachments/assets/abc-1', 'https://evil.example/x.png'],
        },
        { title: 'Un PR que no está', text: 'Sin PR.', app: 'tienda', pr: null, section: 'nuevo', imageUrls: [] },
      ],
    });
    // Without a headline, its first item's; with nothing that's noticed, none.
    expect(parseUpdate(JSON.stringify({ items: [OUTPUT.items[0]] }), ['backoffice'], [3]).title).toBe('Filtrar por cliente');
    expect(parseUpdate(JSON.stringify({ titulo: 'x', items: [] }), ['backoffice'], [3])).toEqual({ items: [] });
  });

  it('writes it with the run, notes the issues its PRs name, and announces it', async () => {
    runAgentTask.mockImplementation(async (task: { outputPath: string; dir: string; apps: Array<{ id: string }>; changes: unknown[] }) => {
      // Never in ronin's data dir, which the agent's user can't enter.
      expect(task.dir).toBe(join(process.env.WORKTREE_BASE_PATH!, 'update-out', 'v1.0.1'));
      expect(task.outputPath.startsWith(config.portal.dataDir)).toBe(false);
      expect(task.apps.map((a) => a.id)).toEqual(['backoffice', 'tienda']);
      expect(task.changes).toHaveLength(2);
      await writeFile(task.outputPath, JSON.stringify(OUTPUT));
      return '';
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from('png'), { status: 200, headers: { 'content-type': 'image/png' } })),
    );
    await addDeploy(record());
    await inRepo(() => writeUpdate(record()));
    vi.unstubAllGlobals();
    expect(await getUpdate('acme/app', 'v1.0.1')).toMatchObject({
      state: 'ready',
      attempts: 1,
      title: 'Filtrar los pedidos por cliente',
      description: 'En Pedidos, un filtro nuevo por cliente.',
      prIssues: { 3: [40] },
      // Only the image from GitHub, saved by its item and place.
      items: [expect.objectContaining({ pr: 3, images: ['1-1.png'] }), expect.objectContaining({ pr: null })],
    });
    expect((await getUpdate('acme/app', 'v1.0.1'))!.items[1].images).toBeUndefined();
    expect(readFileSync(join(updateMediaDir('acme/app', 'v1.0.1'), '1-1.png'), 'utf8')).toBe('png');
    expect(announceUpdate).toHaveBeenCalledWith(expect.objectContaining({ tag: 'v1.0.1' }));
    // Written: never again.
    await inRepo(() => writeUpdate(record()));
    expect(runAgentTask).toHaveBeenCalledTimes(1);
  });

  it('marks it failed and says so when the run leaves nothing usable, and still announces the update', async () => {
    runAgentTask.mockResolvedValue('');
    await addDeploy(record());
    await inRepo(() => writeUpdate(record()));
    expect(await getUpdate('acme/app', 'v1.0.1')).toMatchObject({ state: 'failed', attempts: 1 });
    expect(notifyBlocker).toHaveBeenCalledWith(expect.objectContaining({ reason: expect.stringContaining('No se pudo escribir la novedad de v1.0.1') }));
    expect(announceUpdate).toHaveBeenCalled();
  });

  it('writes the releases of the last days that need it: not a pre-release, not one written or out of tries', async () => {
    await addDeploy(record());
    await addDeploy(record({ tag: 'v1.0.2' }));
    await addDeploy(record({ tag: 'v1.0.3', prerelease: true }));
    await addDeploy(record({ tag: 'v0.9.0', at: '2026-10-01T00:00:00Z' }));
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.2', state: 'ready', attempts: 1, items: [], prIssues: {}, createdAt: '' });
    expect((await inRepo(() => updatesToWrite())).map((r) => r.tag)).toEqual(['v1.0.1']);
    expect(recordFoundReleases).toHaveBeenCalled();
    expect(await withActiveRepo({ ...entry, portal: undefined }, () => updatesToWrite())).toEqual([]);
  });
});

// #508: without quota no entry spends a try, and nobody is told.
describe('a release’s entry without Claude quota', () => {
  it('is not claimed while the quota is out', async () => {
    await addDeploy(record());
    gate.wait = new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });

    expect(await inRepo(() => updatesToWrite())).toEqual([]);
  });

  it('cut by the limit, gives the try back and tells no one', async () => {
    runAgentTask.mockRejectedValue(new AgentQuotaError('limit', { resetAt: '2099-01-01T05:00:00.000Z' }));
    await addDeploy(record());

    await inRepo(() => writeUpdate(record()));

    expect(await getUpdate('acme/app', 'v1.0.1')).toMatchObject({ state: 'failed', attempts: 0 });
    expect(notifyBlocker).not.toHaveBeenCalled();
    expect((await inRepo(() => updatesToWrite())).map((r) => r.tag)).toEqual(['v1.0.1']);
  });
});
