import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { SpecSession } from '../store.js';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';

const REPO = 'northwind/shoppingcart';

// The repo's code integration, the fake (#970): the spec's branch is pushed, and its pull request takes #61.
const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));
const addIssueAssignees = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/github/github.js', () => ({
  addIssueAssignees: (...args: unknown[]) => addIssueAssignees(...args),
}));
vi.mock('@platform/github/assignable.js', () => ({ roninAssignable: () => true }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: REPO, worktreeBaseRef: 'origin/main' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent', worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { openSpecPr } = await import('../pr.js');
const { specPrStateOf } = await import('@domains/model/pr-flags.js');

// The spec's pull request is handed to ronin in the model (#970), not by
// its assignee: that one is only what people see on GitHub.
describe("a spec's pull request", () => {
  const db = useTestDb(['pr_flags']);
  const session = { repo: REPO, issueKey: `${REPO}#9`, issueNumber: 9, workId: null, branch: 'ronin/9/spec' } as unknown as SpecSession;
  let repo: FakeRepo;

  beforeEach(() => {
    repo = fakeRepo(REPO);
    fake.repo = repo;
    repo.code.world.push(repo.project, 'ronin/9/spec', { 'docs/ronin/specs/total.md': '# Total' }, { from: 'main' });
    repo.code.nextNumber = 61;
  });

  it('opens handed to ronin in the model, and assigned to it on GitHub', async () => {
    // Act
    const opened = await openSpecPr(db(), session, { title: 'Spec: el total', body: 'El spec.' });

    // Assert
    expect(opened.number).toBe(61);
    expect(await repo.code.getChange(repo.change(61))).toMatchObject({ draft: true, base: 'main', body: 'Refs #9\n\nEl spec.' });
    expect(await specPrStateOf(db(), REPO, 61)).toBe('ready');
    expect(addIssueAssignees).toHaveBeenCalledWith(61, ['ronin-agent']);
  });

  it('is handed to ronin even when the assignee does not go out', async () => {
    // Arrange
    addIssueAssignees.mockRejectedValueOnce(new Error('forbidden'));

    // Act
    await openSpecPr(db(), session, { title: 'Spec: el total', body: 'El spec.' });

    // Assert
    expect(await specPrStateOf(db(), REPO, 61)).toBe('ready');
  });
});
