import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { fakeRepo } from './fake-repo.js';

const REPO = 'northwind/shoppingcart';

const state = vi.hoisted(() => ({ tracker: null as unknown, repo: null as unknown, byConnection: {} as Record<string, unknown> }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => state.tracker }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => state.repo }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({ resolve: async (id: string) => state.byConnection[id] }),
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'dev' } }));

const issues = await import('../repo-issues.js');

const project = { repo: REPO };
let github: FakeIssues;

beforeEach(() => {
  github = new FakeIssues({ connectionId: 'conn-github', capabilities: { customStates: false } });
  state.tracker = { connectionId: github.connectionId, issues: github, project };
  state.repo = fakeRepo(REPO);
  state.byConnection = { 'conn-github': github };
});

// An issue of the active repo by its number, through the issues contract (#970).
describe('the issues of the active repo', () => {
  it('reads one by its number with the tracker that numbers them', async () => {
    // Arrange
    const opened = await github.create({ title: 'El total', body: 'Suma mal.', project }, 'k1');

    // Act
    const read = await issues.readRepoIssue(Number(opened.ref.id));

    // Assert
    expect(read).toMatchObject({ title: 'El total', body: 'Suma mal.' });
  });

  it('writes the same comment once', async () => {
    // Arrange
    const opened = await github.create({ title: 'El total', body: '', project }, 'k1');
    const number = Number(opened.ref.id);

    // Act
    await issues.commentOnRepoIssue(number, 'Listo.');
    await issues.commentOnRepoIssue(number, 'Listo.');

    // Assert
    expect((await github.comments(opened.ref)).map((c) => c.body)).toEqual(['Listo.']);
  });

  it("goes with the GitHub connection of the code when the tracker doesn't number by repo", async () => {
    // Arrange
    const linear = { connectionId: 'conn-linear', actor: github.actor, capabilities: github.capabilities };
    state.tracker = { connectionId: 'conn-linear', issues: linear, project };
    const opened = await github.create({ title: 'El total', body: '', project }, 'k1');

    // Act
    const { ref } = await issues.repoIssue(Number(opened.ref.id));
    const created = await issues.openRepoIssue({ title: 'Lineamientos', body: 'Propuesta.' }, 'k2');

    // Assert
    expect(ref.connectionId).toBe('conn-github');
    expect(created.url).toBe((await github.get(github.workRef(project, 2))).url);
  });
});
