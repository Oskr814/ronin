import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

// `preview.restart` (#1447): the app started again with what the workshop
// has, sent or not. Invented data.

vi.mock('@platform/logger.js', async (importOriginal) => ({ ...(await importOriginal<object>()), log: { error: vi.fn(), info: vi.fn() } }));
let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));

let dir: string;
const h = vi.hoisted(() => ({ acciones: true, free: true, rerun: vi.fn(), code: vi.fn(async (..._: unknown[]) => ['api']), release: vi.fn(async () => {}) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', worktreeBasePath: dir }) }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [] }));
vi.mock('@domains/access/team.js', () => ({ teamAccess: async () => ({}), can: () => h.acciones }));
vi.mock('../preview/dirs.js', () => ({ acquirePreviewLock: async () => h.free, releasePreviewLock: h.release }));
vi.mock('@domains/runtime/app.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  appRerun: (...args: unknown[]) => h.rerun(...args),
  restartCode: h.code,
  checkoutAgent: async () => null,
}));

const { restartForChat } = await import('../preview/restart.js');
const { patchPreview, readPreviewOf, writePreview } = await import('../preview/state.js');

const install = { name: 'dependencias', run: 'pnpm install', rerunOn: ['pnpm-lock.yaml'] };
const migrate = { name: 'migraciones', run: 'pnpm migrate', rerunOn: ['migrations/**'] };
const seed = { name: 'seeds', run: 'pnpm seed' };
const api = { name: 'api', start: 'node api.js' };
const MANIFEST = JSON.stringify({
  apps: {
    api: {
      path: '.',
      steps: [install, migrate, seed, api],
      baseUrl: 'http://127.0.0.1:{{port.api}}',
      users: [{ role: 'Admin', username: 'persona@example.com', password: 'password' }],
      login: [{ goto: '/login' }],
    },
  },
});

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();

async function write(path: string, text: string): Promise<void> {
  await mkdir(join(dir, path, '..'), { recursive: true });
  await writeFile(join(dir, path), text);
}

describe.skipIf(!TEST_DATABASE_URL)('restartForChat', () => {
  let drop: () => Promise<void> = async () => {};
  let turn = 0;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ronin-restart-'));
    Object.assign(h, { acciones: true, free: true });
    h.rerun.mockReset().mockResolvedValue({});
    h.code.mockClear();
    h.release.mockClear();
    turn++;
    git('init', '-q');
    await write('api.js', '1');
    await write('.gitignore', '.ronin-app/\n');
    await write('.ronin-app/preview-manifest.json', MANIFEST);
    git('add', '-A');
    git('commit', '-qm', 'base');
    await db!.deleteFrom('pr_previews').execute();
    await writePreview({
      prNumber: 7,
      status: 'up',
      dir,
      appName: 'api',
      sha: git('rev-parse', 'HEAD'),
      url: 'https://preview.example.com',
      startedAt: '2026-12-26T10:00:00.000Z',
    });
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));
  afterAll(() => drop());

  const stepsRun = () => (h.rerun.mock.calls[0]![2] as Array<{ name: string }>).map((s) => s.name);

  it('takes commits not sent, edits and new files, and never the seeds; the preview keeps its commit', async () => {
    const before = await readPreviewOf(7);
    await write('pnpm-lock.yaml', 'b');
    git('add', '-A');
    git('commit', '-qm', 'sin enviar');
    await write('api.js', '2');
    await write('migrations/2.sql', 'x');

    const answer = await restartForChat(7, 'persona', turn);

    expect(answer).toEqual({ status: 'up' });
    expect([...(h.code.mock.calls[0]![1] as string[])].sort()).toEqual(['api.js', 'migrations/2.sql', 'pnpm-lock.yaml']);
    expect(stepsRun()).toEqual(['dependencias', 'migraciones', 'api']);
    expect((await readPreviewOf(7))?.sha).toBe(before?.sha);
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('only starts it again when nothing changed', async () => {
    const answer = await restartForChat(7, 'persona', turn);

    expect(answer).toEqual({ status: 'up' });
    expect(stepsRun()).toEqual(['api']);
  });

  it('runs every step that repeats when its commit is gone', async () => {
    await patchPreview(7, { sha: 'f'.repeat(40) });

    await restartForChat(7, 'persona', turn);

    expect(stepsRun()).toEqual(['dependencias', 'migraciones', 'api']);
  });

  it('says why it failed, with the log, and lets the preview go', async () => {
    h.rerun.mockRejectedValue(new Error('falló "migraciones": la tabla ya existe'));
    await write('.ronin-app/rerun.log', 'ERROR: relation exists');

    const answer = await restartForChat(7, 'persona', turn);

    expect(answer).toEqual({ status: 'failed', error: 'falló "migraciones": la tabla ya existe', log: expect.stringContaining('relation exists') });
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('says it is still going, and the next call of the turn hears that same restart', async () => {
    let end!: () => void;
    h.rerun.mockReturnValue(new Promise<void>((resolve) => (end = resolve)));

    const first = await restartForChat(7, 'persona', turn, 5);
    await vi.waitFor(() => expect(h.rerun).toHaveBeenCalled());
    end();
    const second = await restartForChat(7, 'persona', turn);

    expect([first, second]).toEqual([{ status: 'running' }, { status: 'up' }]);
    expect(h.rerun).toHaveBeenCalledTimes(1);
  });

  it('starts another in a later turn, when the one before ended unheard', async () => {
    let end!: () => void;
    h.rerun.mockReturnValueOnce(new Promise<void>((resolve) => (end = resolve)));
    await restartForChat(7, 'persona', turn, 5);
    await vi.waitFor(() => expect(h.rerun).toHaveBeenCalled());
    end();
    await vi.waitFor(() => expect(h.release).toHaveBeenCalled());

    const later = await restartForChat(7, 'persona', ++turn);

    expect(later).toEqual({ status: 'up' });
    expect(h.rerun).toHaveBeenCalledTimes(2);
  });

  it('is refused without permission, while ronin works on it, or when it is not up', async () => {
    h.acciones = false;
    const denied = await restartForChat(7, 'persona', turn).catch((e: Error) => e.message);
    Object.assign(h, { acciones: true, free: false });
    const busy = await restartForChat(7, 'persona', turn).catch((e: Error) => e.message);
    h.free = true;
    await patchPreview(7, { status: 'paused' });
    const paused = await restartForChat(7, 'persona', turn).catch((e: Error) => e.message);

    expect(denied).toContain('no tiene permiso');
    expect(busy).toContain('ya está trabajando');
    expect(paused).toContain('no está arriba');
    expect(h.rerun).not.toHaveBeenCalled();
  });
});
