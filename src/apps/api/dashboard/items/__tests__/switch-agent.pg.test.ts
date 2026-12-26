import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { IssueView, ItemRef } from '../types.js';

// «Continuar con …» on a work whose agent is out of quota: the rest of it
// runs with another agent of its workspace. Invented data.
const db = useTestDb(['quotas', 'blocks', 'events', 'external_refs', 'works', 'projects', 'workspace_agents', 'workspaces', 'connections']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/agents/program/programs.js', () => ({ missingProgram: () => null, programRetryAt: async () => new Date() }));

const REPO = 'northwind/shoppingcart';
const RESET = new Date(Date.now() + 3_600_000).toISOString();
const page = vi.hoisted(() => ({ ref: null as unknown, work: null as unknown }));
vi.mock('../service/context.js', () => ({
  itemRef: async () => ({ entry: { productRepo: REPO, productRepoPath: '/sc' }, ref: page.ref, gh: { repo: REPO, issues: [page.work] } }),
  itemContext: async () => null,
  filesContext: async () => null,
}));

const { switchAgentFor } = await import('../service/switch-agent.js');
const { withWorkAgent } = await import('@platform/agents/work-run.js');
const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { recordQuota } = await import('@platform/quotas/quotas.js');
const { quotaWait } = await import('@platform/quotas/gate.js');

const ENTRY = { productRepo: REPO, productRepoPath: '/sc', claudeConfigDir: '/home/x/.claude-northwind' };
const person = (admin = true) => ({ session: { login: 'persona', token: 't' } as never, access: { admin, repos: [] } as never });
const wake = vi.fn(async () => {});

let work: string;
let claude: string;
let codex: string;

const outOfQuota = (kind: string, name: string) =>
  recordQuota({ resource: `${kind}:${name}`, kind, name, state: 'exhausted', resetAt: RESET, source: 'test', measuredAt: new Date().toISOString() });
const row = () => db().selectFrom('works').select(['agent_connection_id', 'options']).where('id', '=', work).executeTakeFirstOrThrow();
const openBlocks = () => db().selectFrom('blocks').select('id').where('entity_id', '=', work).where('resolved_at', 'is', null).execute();
// Whether the tick finds the work waiting for quota.
const waits = () => withActiveRepo(ENTRY, () => withWorkAgent({ workId: work }, async () => (await quotaWait()) !== null));

beforeEach(async () => {
  wake.mockClear();
  const connection = async (integration: string, config: object) =>
    (
      await db()
        .insertInto('connections')
        .values({ integration, name: integration, roles: ['agent'], actor_profile: 'service_account', config: JSON.stringify(config) })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  claude = await connection('claude', { claudeConfigDir: ENTRY.claudeConfigDir });
  codex = await connection('codex', { account: 'equipo', codexHome: '/codex/equipo' });
  const { id: workspace } = await db()
    .insertInto('workspaces')
    .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', default_agent_connection_id: claude })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db()
    .insertInto('workspace_agents')
    .values([claude, codex].map((connection_id) => ({ workspace_id: workspace, connection_id })))
    .execute();
  const { id: project } = await db()
    .insertInto('projects')
    .values({ workspace_id: workspace, repo: REPO, config: '{}' })
    .returning('id')
    .executeTakeFirstOrThrow();
  work = (
    await db()
      .insertInto('works')
      .values({
        workspace_id: workspace,
        project_id: project,
        key: `${REPO}#12`,
        title: 'El total',
        origin: 'assigned',
        state: 'in_progress',
        options: JSON.stringify({ run: { level: 'advanced' }, planned: true }),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await db()
    .insertInto('blocks')
    .values({ entity_type: 'work', entity_id: work, reason: 'quota_exhausted', detail: 'sin cuota', unblock: JSON.stringify({ resolveAt: RESET }) })
    .execute();
  await outOfQuota('claude', 'northwind');

  page.ref = { kind: 'issue', number: 12 } satisfies ItemRef;
  page.work = {
    id: `${REPO}#12`,
    key: `${REPO}#12`,
    number: 12,
    workId: work,
    slices: [{ index: 0, title: 'Modelo', checked: false, prNumber: 20 }],
  } as Partial<IssueView>;
});

describe('going on with another agent', () => {
  it('moves the work to it at its level, resolves its wait and starts it now', async () => {
    // Arrange
    const before = await waits();

    // Act
    const done = await switchAgentFor(person(), `${REPO}#12`, codex, wake);

    // Assert
    expect(before).toBe(true);
    expect(done).toEqual({ agent: 'Codex' });
    expect(await row()).toEqual({ agent_connection_id: codex, options: { run: { level: 'advanced' }, planned: true } });
    expect(await openBlocks()).toEqual([]);
    expect(await waits()).toBe(false);
    expect(wake).toHaveBeenCalledWith(REPO, ['issue-12'], ['issues']);
  });

  it("forgets a model chosen outside the levels, which is the other account's", async () => {
    // Arrange
    await db()
      .updateTable('works')
      .set({ options: JSON.stringify({ run: { model: 'claude-opus-8' } }) })
      .where('id', '=', work)
      .execute();

    // Act
    await switchAgentFor(person(), `${REPO}#12`, codex, wake);

    // Assert
    expect(await row()).toEqual({ agent_connection_id: codex, options: {} });
  });

  it("moves the whole work from the page of one of its parts' pull request", async () => {
    // Arrange
    page.ref = { kind: 'pr', number: 20 };

    // Act
    await switchAgentFor(person(), `${REPO}#20`, codex, wake);

    // Assert
    expect((await row()).agent_connection_id).toBe(codex);
  });

  it('refuses one without quota, one of another workspace and who may not, and changes nothing', async () => {
    // Arrange
    await outOfQuota('codex', 'equipo');

    // Act
    const asked = await Promise.allSettled([
      switchAgentFor(person(), `${REPO}#12`, codex, wake),
      switchAgentFor(person(), `${REPO}#12`, '999999', wake),
      switchAgentFor(person(false), `${REPO}#12`, codex, wake),
    ]);

    // Assert
    expect(asked.map((r) => (r.status === 'rejected' ? (r.reason as { status: number }).status : 'ok'))).toEqual([409, 409, 403]);
    expect((await row()).agent_connection_id).toBeNull();
    expect(await openBlocks()).toHaveLength(1);
    expect(wake).not.toHaveBeenCalled();
  });
});
