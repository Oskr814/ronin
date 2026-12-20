import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTask } from '@platform/agents/agent-task.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { askedOfPart, partsTalk, placeOfTurn } from '../parts-talk.js';
import { addMessage, getConversation, openConversation } from '../store.js';
import type { Conversation } from '../types.js';

// When a part of a spec closes (#1209): what was said in it folds, ronin
// keeps a summary, and the other parts' sessions start from it.

const REPO = 'northwind/shoppingcart';
const item = (n: number) => `${REPO}#${n}`;
const launched: unknown[] = [];
const files = new Map<string, string>();
let write: (task: AgentTask) => Promise<string>;

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: unknown) => launched.push(request) }));
vi.mock('@platform/quotas/gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/quotas/gate.js')>()),
  repoQuotaOut: async () => null,
}));
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (task: AgentTask) => write(task) }));
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: async () => ({ stdout: '', stderr: '' }),
    fs: { exists: async () => false, rm: async () => {}, mkdir: async () => {}, readFile: async () => files.get('summary') ?? '' },
  }),
}));

const { sweepParts, summarize } = await import('../summary.js');

describe.skipIf(!TEST_DATABASE_URL)('a part that closes', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let first: Conversation;
  let second: Conversation;
  const here = <T>(fn: () => Promise<T>) => withActiveRepo({ productRepo: REPO, productRepoPath: '/r', worktreeBasePath: '/wt' } as never, fn);
  const says = (c: Conversation, author: string | null, text: string) =>
    addMessage(db, c, { kind: author ? 'person' : 'ronin', author, sessionLogin: author ?? 'ana-dev', text, status: 'done' });

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    const connection = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'github', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: connection, code_connection_id: connection })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    const work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, key: item(14), title: 'Historial', origin: 'assigned', state: 'in_progress', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    for (const [i, state] of (['merged', 'pending'] as const).entries()) {
      const task = await db
        .insertInto('tasks')
        .values({ work_id: work, position: i + 1, title: ['Lista', 'Filtros'][i]!, state })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'task', entity_id: task.id, connection_id: connection, kind: 'work', external_id: item(15 + i), url: null })
        .execute();
    }
  });
  afterAll(() => drop());

  beforeEach(async () => {
    launched.length = 0;
    files.clear();
    await db.deleteFrom('conversations').execute();
    first = await openConversation(db, REPO, { item: item(15), kind: 'issue', related: [] });
    second = await openConversation(db, REPO, { item: item(16), kind: 'issue', related: [] });
    await says(first, 'ana-dev', 'Muestra 20 por página');
    await says(first, null, 'Listo, de a 20.');
    await says(second, 'luis-qa', 'Que los filtros queden en la URL');
  });

  it('folds what it had, once, and asks for its summary', async () => {
    // Act
    const closed = [await here(() => sweepParts(db)), await here(() => sweepParts(db))];

    // Assert
    const rows = await db.selectFrom('conversations').select(['id', 'closed_n']).execute();
    expect(closed).toEqual([1, 0]);
    expect(new Map(rows.map((r) => [r.id, r.closed_n]))).toEqual(
      new Map([
        [first.id, 2],
        [second.id, null],
      ]),
    );
    expect(launched[0]).toEqual({ repo: REPO, conversation: first.id });
  });

  it('gives the next part its summary instead of what was said, and what was said after it closed', async () => {
    // Arrange
    let asked = '';
    write = async (task) => {
      asked = (await task.prepare()).prompt;
      files.set('summary', 'La lista va de a 20.\n');

      return '';
    };
    await here(() => sweepParts(db));
    await says(first, 'luis-qa', '¿Y los cancelados?');

    // Act
    await here(() => summarize(db, first.id));
    const talk = await partsTalk(db, (await getConversation(db, second.id))!, null);
    const later = await partsTalk(db, (await getConversation(db, second.id))!, new Date(Date.now() + 60_000).toISOString());

    // Assert
    expect(asked).toContain('Muestra 20 por página');
    expect(asked).not.toContain('cancelados');
    expect(talk).toContain('La lista va de a 20.');
    expect(talk).toContain('[Parte 1] luis-qa:\n¿Y los cancelados?');
    expect(talk).not.toContain('Muestra 20 por página');
    expect(later).toBeNull();
  });

  it('leaves it without a summary when it could not be made, and the next part reads what was said', async () => {
    // Arrange
    write = async () => {
      throw new Error('el agente no respondió');
    };
    await here(() => sweepParts(db));

    // Act
    await here(() => summarize(db, first.id));

    // Assert
    const row = await db.selectFrom('conversations').select('summary').where('id', '=', first.id).executeTakeFirstOrThrow();
    expect(row.summary).toBe('');
    expect(await partsTalk(db, second, null)).toContain('Muestra 20 por página');
  });

  it('tells the run of a part what was asked in its chat before it, and each session the page it is written from', async () => {
    expect(await askedOfPart(db, REPO, item(14), 2)).toBe('luis-qa:\nQue los filtros queden en la URL');
    expect(await placeOfTurn(db, first)).toContain('la parte 1 de 2, «Lista» (mergeada)');
  });
});
