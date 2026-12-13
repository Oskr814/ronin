import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRepo, openPr, PERSON, threadOn } from './code-fake.js';

let repo: ReturnType<typeof fakeRepo>;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => repo }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-bot' } }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { isRonin, setReviewStatus, threadsOf } = await import('../code.js');

beforeEach(() => {
  repo = fakeRepo();
});

describe('what the review reads and writes of a PR', () => {
  it('sets a failed review as error, not as a failure of the code', async () => {
    const pr = await openPr(repo, 'feat/a');
    const setStatus = vi.spyOn(repo.code, 'setStatus');

    await setReviewStatus(pr.number, 'error', 'La review falló', { sha: pr.head });

    expect(setStatus).toHaveBeenCalledWith(repo.change(pr.number), {
      name: 'ronin/review',
      state: 'error',
      description: 'La review falló',
      commitSha: pr.head,
    });
  });

  it('names each thread by the number of its first comment, as the actions find it again', async () => {
    const pr = await openPr(repo, 'feat/a');
    await threadOn(repo, pr, 'Ojo con el cero', PERSON);

    const [thread] = await threadsOf(repo, pr.number);
    const found = await repo.code.threadOf(pr.ref, repo.code.commentRef(repo.project, thread!.commentId!, true));

    expect(found?.ref).toEqual(thread!.ref);
    expect(thread!.id).toBe(thread!.ref.id);
    expect(thread!.opener).toEqual(PERSON);
  });

  it("tells ronin's account by its identity, or by the configured login when it has none", () => {
    const own = repo.code.actor.identity;
    const withoutIdentity = fakeRepo({ actor: { profile: 'app', identity: null } }).code;

    expect(isRonin(repo.code, own)).toBe(true);
    expect(isRonin(repo.code, PERSON)).toBe(false);
    expect(isRonin(withoutIdentity, { id: '9', login: 'ronin-bot[bot]' })).toBe(true);
  });
});
