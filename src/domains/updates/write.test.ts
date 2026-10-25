import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
const getPullRequestStatus = vi.fn(async (pr: unknown) => ({ body: pr === 3 ? 'Parte de #40' : '' }));
vi.mock('@platform/github/github.js', () => ({ getPullRequestStatus: (...args: unknown[]) => getPullRequestStatus(...(args as [unknown])) }));
const notifyBlocker = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ notifyBlocker: (...args: unknown[]) => notifyBlocker(...args), sendMail: vi.fn() }));
const announceUpdate = vi.fn(async (..._args: unknown[]) => {});
vi.mock('./announce.js', () => ({ announceUpdate: (...args: unknown[]) => announceUpdate(...args) }));
const recordFoundReleases = vi.fn(async (..._args: unknown[]) => 0);
vi.mock('../deploys/deploy.js', () => ({ recordFoundReleases: (...args: unknown[]) => recordFoundReleases(...args) }));

const { parseUpdate, updatesToWrite, writeUpdate } = await import('./write.js');
const { getUpdate, saveUpdate } = await import('./store.js');
const { addDeploy } = await import('../deploys/store.js');
import type { DeployRecord } from '../deploys/store.js';

const entry: RepoEntry = { productRepo: 'acme/app', productRepoPath: '/nope', deploy: {}, portal: { name: 'Acme', apps: { backoffice: { name: 'Backoffice' }, tienda: { name: 'Tienda', description: 'La tienda' } } } };
const record = (over: Partial<DeployRecord> = {}): DeployRecord => ({ repo: 'acme/app', tag: 'v1.0.1', prerelease: false, mode: 'all', base: 'v1.0.0', sha: 'abc', url: '', changes: [{ pr: 3, subject: 'feat: filtros (#3)' }, { pr: 4, subject: 'chore: deps (#4)' }], pedidos: [], by: 'persona', at: new Date().toISOString(), state: 'running', ...over });
const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo(entry, fn);
const OUTPUT = { resumenes: { backoffice: 'Ahora filtras los pedidos por cliente.', tienda: 'Un cambio en la tienda.', vacia: 'una app sin ítems', otra: 'no es una app' }, items: [{ app: 'backoffice', pr: 3, titulo: 'Filtrar por cliente', texto: 'En Pedidos, arriba.' }, { app: 'otra', pr: 3, titulo: 'x', texto: 'y' }, { app: 'tienda', pr: 99, titulo: 'Un PR que no está', texto: 'Sin PR.' }, { app: 'tienda', titulo: 'sin texto' }] };

beforeEach(async () => {
  vi.clearAllMocks();
  await rm(config.portal.dataDir, { recursive: true, force: true });
  await rm(config.deploys.dataDir, { recursive: true, force: true });
});

describe('a release’s entry in Novedades (#462)', () => {
  it('keeps only what has a usable shape: apps of the portal, PRs of the release, a summary only with items', () => {
    expect(parseUpdate(JSON.stringify(OUTPUT), ['backoffice', 'tienda', 'vacia'], [3, 4])).toEqual({
      summaries: { backoffice: 'Ahora filtras los pedidos por cliente.', tienda: 'Un cambio en la tienda.' },
      items: [{ title: 'Filtrar por cliente', text: 'En Pedidos, arriba.', app: 'backoffice', pr: 3 }, { title: 'Un PR que no está', text: 'Sin PR.', app: 'tienda', pr: null }],
    });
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
    await addDeploy(record());
    await inRepo(() => writeUpdate(record()));
    expect(await getUpdate('acme/app', 'v1.0.1')).toMatchObject({ state: 'ready', attempts: 1, prIssues: { 3: [40] }, items: [expect.objectContaining({ pr: 3 }), expect.objectContaining({ pr: null })] });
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
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.2', state: 'ready', attempts: 1, summaries: {}, items: [], prIssues: {}, createdAt: '' });
    expect((await inRepo(() => updatesToWrite())).map((r) => r.tag)).toEqual(['v1.0.1']);
    expect(recordFoundReleases).toHaveBeenCalled();
    expect(await withActiveRepo({ ...entry, portal: undefined }, () => updatesToWrite())).toEqual([]);
  });
});
