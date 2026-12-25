import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { AgentQuotaError } from '@platform/agents/errors.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
// The agent, git and the tracker are stand-ins: what's checked is what the
// agent is given and what's made of its answer.
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (task: unknown) => runAgentTask(task) }));
vi.mock('@platform/git/worktree.js', () => ({ removeWorktreeDir: async () => {} }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, out: { stdout: string; stderr: string }) => void) =>
    cb(null, { stdout: '', stderr: '' }),
}));
const work = (n: number, status = 'open') => ({ ref: { id: String(n) }, key: `SAN-${n}`, title: `Paso ${n}`, body: `Detalle ${n}`, status });
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({ resolve: async () => ({ projects: { works: async () => [work(1), work(2), work(3), work(4), work(5, 'closed')] } }) }),
}));

const { createGroup, getGroup } = await import('@domains/model/groups/store.js');
const { readOrder } = await import('../read.js');

const REPO = 'northwind/shoppingcart';

// The order of a group worked out by the agent (#1146).
describe.skipIf(!TEST_DATABASE_URL)('readOrder', () => {
  let drop: () => Promise<void>;
  let dir: string;
  let group: number;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
    dir = await mkdtemp(join(tmpdir(), 'order-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await drop();
  });

  beforeEach(async () => {
    runAgentTask.mockReset();
    for (const table of ['work_groups', 'external_refs', 'works', 'tracker_projects', 'workspaces', 'connections'] as const)
      await db!.deleteFrom(table).execute();
    const conn = (
      await db!
        .insertInto('connections')
        .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (await db!.insertInto('workspaces').values({ slug: 't', name: 'T', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const children = JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ ref: { id: String(n) }, key: `SAN-${n}` })));
    const project = (
      await db!
        .insertInto('tracker_projects')
        .values({
          workspace_id: workspace,
          connection_id: conn,
          external_id: '100',
          kind: 'epic',
          key: 'SAN-20',
          title: 'Pagos',
          url: '',
          repo: REPO,
          children,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    // SAN-3 goes on in ronin already; SAN-4, nobody delegated it.
    const { id } = await db!
      .insertInto('works')
      .values({ workspace_id: workspace, title: 'Paso 3', origin: 'assigned', state: 'in_progress', options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db!.insertInto('external_refs').values({ entity_type: 'work', entity_id: id, connection_id: conn, kind: 'work', external_id: '3' }).execute();
    group = await createGroup(db!, {
      projectId: project,
      connectionId: conn,
      repo: REPO,
      by: 'ana',
      said: '',
      items: [1, 2].map((n) => ({ externalId: String(n), key: `SAN-${n}` })),
      blockers: [],
      preview: false,
    });
  });

  const read = () => withActiveRepo({ productRepo: REPO, productRepoPath: dir, worktreeBasePath: dir } as unknown as RepoEntry, () => readOrder(group));
  type Task = { prepare: () => Promise<{ prompt: string }> };
  const paths = async (task: Task) => {
    const { prompt } = await task.prepare();

    return { issues: /Los issues: (.+)\.\n/.exec(prompt)![1]!, output: /Tu salida, el JSON de la skill: (.+)/.exec(prompt)![1]! };
  };

  it('gives the agent the group whole and the ones going on, and keeps what each one waits for', async () => {
    // Arrange
    let given: unknown;
    runAgentTask.mockImplementation(async (task: Task) => {
      const { issues, output } = await paths(task);
      given = JSON.parse(await readFile(issues, 'utf8'));
      await writeFile(output, JSON.stringify({ needs: [{ issue: 'SAN-2', needs: 'SAN-3', why: 'Usa su tabla', from: 'read' }] }));
    });

    // Act
    await read();

    // Assert
    expect(given).toEqual({
      group: [1, 2].map((n) => ({ key: `SAN-${n}`, title: `Paso ${n}`, description: `Detalle ${n}` })),
      others: [{ key: 'SAN-3', title: 'Paso 3', description: 'Detalle 3' }],
    });
    expect(await getGroup(db!, group)).toMatchObject({ state: 'ready', waits: [{ issue: '2', needs: '3', source: 'read' }] });
  });

  it('is left failed when the agent fails, and waiting when there’s no quota', async () => {
    // Arrange
    runAgentTask.mockRejectedValueOnce(new AgentQuotaError('sin cuota', { resetAt: new Date().toISOString() }));
    runAgentTask.mockRejectedValueOnce(new Error('pasó su tiempo'));

    // Act
    await read();
    const waiting = await getGroup(db!, group);
    await read();

    // Assert
    expect(waiting?.state).toBe('reading');
    expect(await getGroup(db!, group)).toMatchObject({ state: 'failed', error: 'pasó su tiempo' });
  });
});
