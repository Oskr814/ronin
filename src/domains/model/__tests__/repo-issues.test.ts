import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';

const REPO = 'northwind/shoppingcart';

// Which connection numbers the repo's issues is numberedIssues' (tested in
// registry/numbered-issues.test.ts): here, GitHub Issues as the fake.
const state = vi.hoisted(() => ({ numbered: null as unknown }));
vi.mock('@platform/integrations/registry/numbered-issues.js', () => ({
  numberedIssues: async () => state.numbered,
  issueByNumber: async () => state.numbered,
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'dev' } }));

const tracker = vi.hoisted(() => ({ other: null as unknown, create: vi.fn(async () => ({ work: { url: 'https://linear.app/x/issue/ENG-1' } })) }));
vi.mock('../tracker-work.js', () => ({ otherTracker: async () => tracker.other, createTrackerWork: tracker.create }));

const issues = await import('../repo-issues.js');

const project = { repo: REPO };
let github: FakeIssues;

beforeEach(() => {
  tracker.other = null;
  github = new FakeIssues({ connectionId: 'conn-github', capabilities: { customStates: false } });
  state.numbered = { issues: github, project, ref: (n: number) => github.workRef(project, n) };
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

  it('opens one in the repo once per key', async () => {
    // Act
    const first = await issues.openRepoIssue({ title: 'Lineamientos', body: 'Propuesta.' }, 'k1');
    const again = await issues.openRepoIssue({ title: 'Lineamientos', body: 'Propuesta.' }, 'k1');

    // Assert
    expect(again.url).toBe(first.url);
    expect((await github.get(github.workRef(project, 1))).title).toBe('Lineamientos');
  });

  it("opens it in the workspace's tracker when that isn't GitHub (#1294)", async () => {
    // Arrange
    tracker.other = { db: 'db', issues: new FakeIssues({ connectionId: 'conn-linear' }) };

    // Act
    const opened = await issues.openRepoIssue({ title: 'Lineamientos', body: 'Propuesta.' }, 'k1');

    // Assert
    expect(opened.url).toBe('https://linear.app/x/issue/ENG-1');
    expect(tracker.create).toHaveBeenCalledWith('db', REPO, { title: 'Lineamientos', body: 'Propuesta.' }, 'k1', { by: null });
    expect(await github.openWorks()).toEqual([]);
  });
});
