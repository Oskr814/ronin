import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
let base = '';
let repo = 'acme/product';
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: repo, worktreeBasePath: base }) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent', mode: 'personal' } }));

const { listPreviewStates, publishedPreviewPorts, readPreviewOf } = await import('../preview.js');
const { writePreview } = await import('../preview/state.js');
const { inTheWay, previewsUp } = await import('../preview/limits.js');

const preview = (pr: number, state: Record<string, unknown>) =>
  writePreview({ prNumber: pr, status: 'up', dir: `/w/workshop-${pr}`, appName: 'webapp', sha: 'abc', url: `https://h:2000${pr % 10}`, ...state } as never);

describe.skipIf(!TEST_DATABASE_URL)('the previews in pr_previews', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
    base = await mkdtemp(join(tmpdir(), 'ronin-preview-states-'));
    await preview(408, { preparing: true });
    // Its worker is this very process: alive.
    await writeFile(join(base, '.preview-pr-408.lock'), String(process.pid));
    await preview(409, { preparing: true });
    // A worker that died while preparing.
    await writeFile(join(base, '.preview-pr-409.lock'), '999999999');
    await preview(410, {
      users: [{ role: 'Administrador', username: 'admin@ejemplo.test', password: 'clave' }],
      data: { preparado: ['Un pedido vencido'], noPreparado: [] },
      published: [{ public: 20000, local: 41234 }],
    });
    await preview(411, { status: 'paused', published: [{ public: 20001, local: 5173 }] });
  });
  afterAll(async () => drop());

  it('says a preview is still preparing its data only while its worker lives', async () => {
    const states = Object.fromEntries((await listPreviewStates()).map((s) => [s.prNumber, s.preparing ?? false]));

    expect(states).toEqual({ 408: true, 409: false, 410: false, 411: false });
  });

  it("reads a PR's preview with its users and data, and nothing for a PR without one or of another repo", async () => {
    const up = await readPreviewOf(410);
    const none = await readPreviewOf(412);
    repo = 'contoso/contoso';
    const elsewhere = await readPreviewOf(410);
    repo = 'acme/product';

    expect(up).toMatchObject({ status: 'up', dir: '/w/workshop-410', users: [{ username: 'admin@ejemplo.test' }], data: { preparado: ['Un pedido vencido'] } });
    expect(none).toBeNull();
    expect(elsewhere).toBeNull();
  });

  it('opens the ports of the previews up only, never a paused one', async () => {
    expect(await publishedPreviewPorts()).toEqual([{ public: 20000, local: 41234 }]);
  });

  it('lists the previews up across repos, oldest first, each with its workspace', async () => {
    const ws = await db!
      .insertInto('workspaces')
      .values({ slug: 'w', name: 'W' } as never)
      .returning('id')
      .executeTakeFirstOrThrow();
    await db!
      .insertInto('projects')
      .values({ workspace_id: ws.id, repo: 'contoso/contoso' } as never)
      .execute();
    repo = 'contoso/contoso';
    await preview(5, { startedAt: '2026-12-01T00:00:00.000Z' });
    repo = 'acme/product';

    const up = await previewsUp();

    expect(up.find((p) => p.repo === 'contoso/contoso')).toEqual({
      repo: 'contoso/contoso',
      pr: 5,
      workspace: String(ws.id),
      startedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(up.map((p) => p.startedAt)).toEqual([...up.map((p) => p.startedAt)].sort());
    expect(up.map((p) => p.pr)).not.toContain(411);
    expect(up.filter((p) => p.repo === 'acme/product').every((p) => p.workspace === 'repo:acme/product')).toBe(true);
  });
});

describe('inTheWay', () => {
  const up = (repo: string, pr: number, workspace: string, startedAt: string) => ({ repo, pr, workspace, startedAt });
  const a1 = up('a/a', 1, '1', '2026-12-01T01:00:00Z');
  const a2 = up('a/a', 2, '1', '2026-12-01T02:00:00Z');
  const b3 = up('b/b', 3, '2', '2026-12-01T03:00:00Z');

  it("pauses nothing while there's room", () => {
    expect(inTheWay([a1], { repo: 'a/a', pr: 9, workspace: '1' }, { workspace: 2, all: 4 })).toEqual([]);
  });

  it("pauses the oldest of the workspace when it's full, not another workspace's", () => {
    expect(inTheWay([a1, a2, b3], { repo: 'a/a', pr: 9, workspace: '1' }, { workspace: 2, all: 4 })).toEqual([a1]);
  });

  it("pauses the oldest of any workspace when the installation's full", () => {
    expect(inTheWay([a1, a2, b3], { repo: 'b/b', pr: 9, workspace: '2' }, { workspace: 2, all: 3 })).toEqual([a1]);
  });

  it('never counts the preview that is coming up again', () => {
    expect(inTheWay([a1, a2], { repo: 'a/a', pr: 2, workspace: '1' }, { workspace: 2, all: 4 })).toEqual([]);
  });
});
