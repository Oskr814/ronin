import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { useTestDb } from '@platform/db/use-test-db.js';

const REPO = 'northwind/shoppingcart';
const h = vi.hoisted(() => ({ issues: null as unknown, createIssue: vi.fn(async () => ({ number: 40, url: 'https://github.com/x/40' })) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'dev' } }));
vi.mock('@platform/actions/executors.js', () => ({ createIssue: h.createIssue }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: async () => h.issues, forget: () => {} }) }));

const { openRunIssue } = await import('../run-issue.js');

const db = useTestDb(['outbox', 'events', 'external_refs', 'works', 'projects', 'workspaces', 'connections']);

let linear: FakeIssues;

beforeEach(async () => {
  vi.clearAllMocks();
  const { id } = await db()
    .insertInto('connections')
    .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
    .returning('id')
    .executeTakeFirstOrThrow();
  linear = new FakeIssues({ connectionId: id });
  h.issues = linear;
  const workspace = await db()
    .insertInto('workspaces')
    .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: id, issues_scope: '{}' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db().insertInto('projects').values({ workspace_id: workspace.id, repo: REPO, config: '{}' }).execute();
});

const states = () => db().selectFrom('works').select(['key', 'state']).orderBy('key').execute();

// An issue an agent opens because someone asked (#1294).
describe('openRunIssue', () => {
  it("goes to the workspace's tracker and never to GitHub, handed to ronin only when asked", async () => {
    // Act
    const left = await openRunIssue({ title: 'Roles', body: 'Contexto', assignRonin: false }, 'ana');
    const taken = await openRunIssue({ title: 'Totales', body: 'Contexto', assignRonin: true }, 'ana');

    // Assert
    expect([left.key, taken.key]).toEqual(['ENG-1', 'ENG-2']);
    expect(left.number).toBeUndefined();
    expect((await linear.openWorks()).map((w) => w.title).sort()).toEqual(['Roles', 'Totales']);
    expect(await states()).toEqual([
      { key: 'ENG-1', state: 'new' },
      { key: 'ENG-2', state: 'ready' },
    ]);
    expect(h.createIssue).not.toHaveBeenCalled();
  });
});
