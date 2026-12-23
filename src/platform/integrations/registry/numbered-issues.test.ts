import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIssues } from '../fakes/issues.js';

const REPO = 'northwind/shoppingcart';
const project = { repo: REPO };

const state = vi.hoisted(() => ({ tracker: null as unknown, code: null as unknown, byConnection: {} as Record<string, unknown> }));
vi.mock('./issues-of.js', () => ({ issuesOf: async () => state.tracker }));
vi.mock('./code-of.js', () => ({ codeOf: async () => state.code }));
vi.mock('./registry.js', () => ({ connectionRegistry: () => ({ resolve: async (id: string) => state.byConnection[id] }) }));

const { issueByNumber, numberedIssues } = await import('./numbered-issues.js');

let github: FakeIssues;

beforeEach(() => {
  github = new FakeIssues({ connectionId: 'conn-github' });
  state.tracker = { connectionId: github.connectionId, issues: github, project };
  state.code = { connectionId: 'conn-github', integration: 'github', project };
  state.byConnection = { 'conn-github': github };
});

describe('the issues of a repo by their number', () => {
  it('goes with the tracker when it numbers its issues by repo', async () => {
    const opened = await github.create({ title: 'El total', body: '', project }, 'k1');

    const numbered = await numberedIssues(REPO);

    expect(numbered.issues).toBe(github);
    expect(numbered.ref(Number(opened.ref.id)).id).toBe(opened.ref.id);
  });

  it("has none when the tracker doesn't number by repo: it never goes to the code's GitHub (#1294)", async () => {
    const linear = new FakeIssues({ connectionId: 'conn-linear' });
    Object.assign(linear, { workRef: undefined });
    state.tracker = { connectionId: 'conn-linear', issues: linear, project };

    const reading = numberedIssues(REPO);

    await expect(reading).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('one issue named by its number', () => {
  it("is the GitHub one of the code when the tracker doesn't number by repo", async () => {
    const linear = new FakeIssues({ connectionId: 'conn-linear' });
    Object.assign(linear, { workRef: undefined });
    state.tracker = { connectionId: 'conn-linear', issues: linear, project };

    const numbered = await issueByNumber(REPO);

    expect(numbered.issues).toBe(github);
    expect(numbered.project).toEqual(project);
  });

  it('says not_found when neither numbers them', async () => {
    const linear = new FakeIssues({ connectionId: 'conn-linear' });
    Object.assign(linear, { workRef: undefined });
    state.tracker = { connectionId: 'conn-linear', issues: linear, project };
    state.code = { connectionId: 'conn-gitlab', integration: 'gitlab', project };

    const reading = issueByNumber(REPO);

    await expect(reading).rejects.toThrow('no tiene issues en GitHub');
  });
});
