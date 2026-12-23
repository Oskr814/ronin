import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { WorkState } from '@platform/db/schema.js';

const REPO = 'northwind/shoppingcart';

// The repo's issues are GitHub Issues, as the fake (numberedIssues is
// tested in registry/numbered-issues.test.ts).
const state = vi.hoisted(() => ({ numbered: null as unknown }));
vi.mock('@platform/integrations/registry/numbered-issues.js', () => ({
  numberedIssues: async () => state.numbered,
  issueByNumber: async () => state.numbered,
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'dev' } }));

const { openUnmanagedIssues } = await import('../repo-issues.js');

const db = useTestDb(['external_refs', 'works', 'projects', 'workspaces', 'connections']);

let github: FakeIssues;
let workOf: (number: number, state: WorkState) => Promise<void>;

beforeEach(async () => {
  const project = { repo: REPO };
  github = new FakeIssues({ connectionId: 'conn-github', capabilities: { customStates: false } });
  state.numbered = { issues: github, project, ref: (n: number) => github.workRef(project, n) };

  const conn = (
    await db()
      .insertInto('connections')
      .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  const workspace = (
    await db().insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
  ).id;
  const projectId = (await db().insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
    .id;

  workOf = async (number, state) => {
    const work = (
      await db()
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: projectId, title: `#${number}`, origin: 'assigned', state, options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db()
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: `${REPO}#${number}` })
      .execute();
  };
});

// What the `ronin` label said, from the model (#970): whether ronin carries the issue.
describe('openUnmanagedIssues', () => {
  it('keeps the open issues without a work ronin carries, whatever their labels', async () => {
    // Arrange
    for (const title of ['Sin trabajo', 'En curso', 'Terminado', 'Cerrado']) await github.create({ title, body: '', project: { repo: REPO } }, title);
    await workOf(2, 'in_progress');
    await workOf(3, 'done');
    github.world.close(github.workRef({ repo: REPO }, 4));

    // Act
    const open = await openUnmanagedIssues([1, 2, 3, 4]);

    // Assert
    expect([...open]).toEqual([1, 3]);
  });

  it('reads nothing when nothing is asked', async () => {
    // Act
    const open = await openUnmanagedIssues([]);

    // Assert
    expect(open.size).toBe(0);
  });
});
