import { describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { SpecSession } from '../store.js';

const REPO = 'northwind/shoppingcart';

const createPullRequest = vi.fn(async (..._args: unknown[]) => 61);
const addIssueAssignees = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/github/github.js', () => ({
  createPullRequest: (...args: unknown[]) => createPullRequest(...args),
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

  it('opens handed to ronin in the model, and assigned to it on GitHub', async () => {
    // Act
    const opened = await openSpecPr(db(), session, { title: 'Spec: el total', body: 'El spec.' });

    // Assert
    expect(opened.number).toBe(61);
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
