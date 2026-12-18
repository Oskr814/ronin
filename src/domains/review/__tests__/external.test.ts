import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import { fakeRepo, openPr, PERSON, threadOn } from './code-fake.js';

vi.mock('@platform/config/config.js', () => ({
  config: { githubLogin: 'ronin' },
}));

let repo: ReturnType<typeof fakeRepo>;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async (): Promise<RepoCode> => repo }));

const isCommitAvailable = vi.fn();
const fetchCommit = vi.fn();
const pruneReviewedPins = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  isCommitAvailable: (...args: unknown[]) => isCommitAvailable(...args),
  fetchCommit: (...args: unknown[]) => fetchCommit(...args),
  pruneReviewedPins: (...args: unknown[]) => pruneReviewedPins(...args),
}));

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), metric: vi.fn() } }));

const getLastReviewedSha = vi.fn();
const pruneLastReviewedSha = vi.fn();
vi.mock('@platform/state/local-state.js', () => ({
  getLastReviewedSha: (...args: unknown[]) => getLastReviewedSha(...args),
  pruneLastReviewedSha: (...args: unknown[]) => pruneLastReviewedSha(...args),
}));

const tableroMentions = vi.fn();
const refuseTableroMention = vi.fn();
vi.mock('@platform/commands/mentions.js', async (importOriginal) => ({
  isFixCommentsRequest: (await importOriginal<typeof import('@platform/commands/mentions.js')>()).isFixCommentsRequest,
  tableroMentions: (...args: unknown[]) => tableroMentions(...args),
  refuseTableroMention: (...args: unknown[]) => refuseTableroMention(...args),
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));

import { findPrsNeedingReview } from '../external.js';

// ronin's own review, with the marker that says which commit it looked at.
const markedReview = (sha: string) => `<!-- ronin:review v=2 sha=${sha} criteria=cafebabe -->\nResumen`;

beforeEach(() => {
  repo = fakeRepo();
  isCommitAvailable.mockReset().mockResolvedValue(true);
  fetchCommit.mockReset().mockResolvedValue(undefined);
  pruneReviewedPins.mockReset().mockResolvedValue(undefined);
  getLastReviewedSha.mockReset().mockResolvedValue(undefined);
  pruneLastReviewedSha.mockReset().mockResolvedValue(undefined);
  tableroMentions.mockReset().mockResolvedValue([]);
  refuseTableroMention.mockReset().mockResolvedValue(undefined);
});

describe('findPrsNeedingReview — reviewCandidates (read-only path, unchanged behavior)', () => {
  it('includes a PR with no prior recorded review', async () => {
    const pr = await openPr(repo, 'feature/x');

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates).toEqual([
      {
        prNumber: pr.number,
        headRefName: 'feature/x',
        headSha: pr.head,
        baseRefName: 'main',
        threadHistory: [],
        openThreads: [],
        mentions: [],
        canExecute: true,
      },
    ]);
  });

  it("leaves out ronin's own PRs and drafts", async () => {
    await openPr(repo, 'ronin/12/slice-1', { author: repo.code.actor.identity });
    await openPr(repo, 'feature/draft', { draft: true });
    const ghost = await openPr(repo, 'feature/ghost', { author: null });

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates.map((c) => c.prNumber)).toEqual([ghost.number]);
  });

  it('excludes a PR whose head SHA matches the last recorded review', async () => {
    const pr = await openPr(repo, 'feature/x');
    getLastReviewedSha.mockResolvedValue(pr.head);

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates).toEqual([]);
  });

  it('includes a PR whose head SHA changed since the last recorded review', async () => {
    const pr = await openPr(repo, 'feature/x');
    getLastReviewedSha.mockResolvedValue('sha-a');

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates).toHaveLength(1);
    expect(reviewCandidates[0].headSha).toBe(pr.head);
  });

  it("takes ronin's threads as its history, and the open ones as what the run can resolve", async () => {
    const pr = await openPr(repo, 'feature/x');
    const open = await threadOn(repo, pr, 'abierto');
    const resolved = await threadOn(repo, pr, 'resuelto');
    await repo.code.resolveThread(pr.ref, resolved, true, null);
    await threadOn(repo, pr, 'de una persona', PERSON);
    repo.code.world.comment(pr.ref, 'Lo dejo así a propósito', PERSON);

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates[0].threadHistory.map((t) => [t.body, t.isResolved])).toEqual([
      ['abierto', false],
      ['resuelto', true],
    ]);
    expect(reviewCandidates[0].openThreads).toEqual([{ id: open.id, ref: open, body: 'abierto', url: expect.any(String) }]);
  });

  it("says which replies in ronin's threads are its own", async () => {
    const pr = await openPr(repo, 'feature/x');
    const thread = await threadOn(repo, pr, 'abierto');
    await repo.code.reply(pr.ref, thread, 'Es a propósito', PERSON);
    await repo.code.reply(pr.ref, thread, 'Entendido', null);

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates[0].threadHistory[0].replies).toEqual([
      { byRonin: false, body: 'Es a propósito' },
      { byRonin: true, body: 'Entendido' },
    ]);
  });

  it('lets the review execute code only on a branch of this same repo, never on a fork', async () => {
    const own = await openPr(repo, 'feature/x');
    const fork = await openPr(repo, 'feature/fork', { fork: true });

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates.find((c) => c.prNumber === own.number)?.canExecute).toBe(true);
    expect(reviewCandidates.find((c) => c.prNumber === fork.number)?.canExecute).toBe(false);
  });

  describe('previousSha', () => {
    it("comes from the marker of ronin's last review first", async () => {
      const pr = await openPr(repo, 'feature/x');
      getLastReviewedSha.mockResolvedValue('aaaaaaa');
      await repo.code.review(pr.ref, { verdict: 'comment', body: markedReview('bbbbbbb') }, null);
      await repo.code.review(pr.ref, { verdict: 'comment', body: markedReview('ccccccc') }, null);
      await repo.code.review(pr.ref, { verdict: 'comment', body: markedReview('ddddddd') }, PERSON);

      const { reviewCandidates } = await findPrsNeedingReview();

      expect(reviewCandidates[0].previousSha).toBe('ccccccc');
    });

    it('falls back to the local cache when the PR has no marked review', async () => {
      await openPr(repo, 'feature/x');
      getLastReviewedSha.mockResolvedValue('aaaaaaa');

      const { reviewCandidates } = await findPrsNeedingReview();

      expect(reviewCandidates[0].previousSha).toBe('aaaaaaa');
    });

    it('is absent on a PR never reviewed', async () => {
      await openPr(repo, 'feature/x');

      const { reviewCandidates } = await findPrsNeedingReview();

      expect(reviewCandidates[0]).not.toHaveProperty('previousSha');
    });

    it('fetches a missing commit once, and goes full review when it is still missing', async () => {
      const gone = await openPr(repo, 'feature/x');
      const late = await openPr(repo, 'feature/y');
      await repo.code.review(gone.ref, { verdict: 'comment', body: markedReview('0000000') }, null);
      await repo.code.review(late.ref, { verdict: 'comment', body: markedReview('1111111') }, null);
      const fetched = new Set<string>();
      fetchCommit.mockImplementation(async (sha: string) => void fetched.add(sha));
      isCommitAvailable.mockImplementation(async (sha: string) => sha === '1111111' && fetched.has('1111111'));

      const { reviewCandidates } = await findPrsNeedingReview();

      expect(fetchCommit).toHaveBeenCalledWith('0000000');
      expect(reviewCandidates.find((c) => c.prNumber === gone.number)).not.toHaveProperty('previousSha');
      expect(reviewCandidates.find((c) => c.prNumber === late.number)?.previousSha).toBe('1111111');
    });
  });

  it('keeps going when one PR fails, still returning the other candidates', async () => {
    const first = await openPr(repo, 'feature/x');
    const failing = await openPr(repo, 'feature/y');
    const last = await openPr(repo, 'feature/z');
    const discussion = repo.code.discussion.bind(repo.code);
    vi.spyOn(repo.code, 'discussion').mockImplementation(async (ref) => {
      if (ref.id === failing.ref.id) throw new Error('GraphQL flaked');
      return discussion(ref);
    });

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates.map((c) => c.prNumber).sort()).toEqual([first.number, last.number].sort());
  });

  it('prunes the reviewed-SHA pins and local-state entries of PRs that are no longer open', async () => {
    const x = await openPr(repo, 'feature/x');
    const y = await openPr(repo, 'feature/y');
    repo.code.world.closeByHand(y.ref);

    await findPrsNeedingReview();

    expect(pruneReviewedPins).toHaveBeenCalledWith([x.number]);
    expect(pruneLastReviewedSha).toHaveBeenCalledWith([x.number]);
  });

  it('only looks at the PRs it was asked about, without pruning', async () => {
    await openPr(repo, 'feature/x');
    const y = await openPr(repo, 'feature/y');

    const { reviewCandidates } = await findPrsNeedingReview([y.number]);

    expect(reviewCandidates.map((c) => c.prNumber)).toEqual([y.number]);
    expect(pruneLastReviewedSha).not.toHaveBeenCalled();
  });
});

describe('findPrsNeedingReview — trustedFixCandidates', () => {
  const asked = { id: 9, kind: 'command' as const, body: '/fix-comments', reactionsEyes: 0, authorLogin: 'someone' };

  it('takes every open thread, also the ones the bot opened itself in an earlier automatic review pass', async () => {
    const pr = await openPr(repo, 'feature/x');
    const own = await threadOn(repo, pr, 'finding ronin itself posted earlier');
    const person = await threadOn(repo, pr, 'Debería ir bajo /api', PERSON);
    const resolved = await threadOn(repo, pr, 'ya resuelto', PERSON);
    await repo.code.resolveThread(pr.ref, resolved, true, null);
    tableroMentions.mockResolvedValue([asked]);

    const { trustedFixCandidates } = await findPrsNeedingReview();

    expect(trustedFixCandidates[0].openThreads).toEqual([
      { id: own.id, commentId: expect.any(Number), body: 'finding ronin itself posted earlier' },
      { id: person.id, commentId: expect.any(Number), body: 'Debería ir bajo /api' },
    ]);
  });

  // Not only fix-comments (#995): a request in words carries the threads too, to answer the ones it touches.
  it('takes a request in words with the open threads', async () => {
    const pr = await openPr(repo, 'feature/x');
    const person = await threadOn(repo, pr, 'Debería ir bajo /api', PERSON);
    tableroMentions.mockResolvedValue([{ ...asked, body: 'Muévelo bajo /api y contesta el hilo' }]);

    const { trustedFixCandidates } = await findPrsNeedingReview();

    expect(trustedFixCandidates[0].openThreads).toEqual([{ id: person.id, commentId: expect.any(Number), body: 'Debería ir bajo /api' }]);
  });

  it("reads each PR's requests once, from the tablero of the repo", async () => {
    const x = await openPr(repo, 'feature/x');
    const y = await openPr(repo, 'feature/y');

    await findPrsNeedingReview();

    expect(tableroMentions.mock.calls.sort()).toEqual([
      ['northwind/shoppingcart', x.number],
      ['northwind/shoppingcart', y.number],
    ]);
  });

  it("keeps the PRs' own order when they finish out of order", async () => {
    const slow = await openPr(repo, 'feature/x');
    await openPr(repo, 'feature/y');
    const discussion = repo.code.discussion.bind(repo.code);
    vi.spyOn(repo.code, 'discussion').mockImplementation(async (ref) => {
      if (ref.id === slow.ref.id) await new Promise((r) => setTimeout(r, 5));
      return discussion(ref);
    });
    const order = (await repo.code.listChanges(repo.project)).map((c) => Number(c.key.split('#')[1]));

    const { reviewCandidates } = await findPrsNeedingReview();

    expect(reviewCandidates.map((c) => c.prNumber)).toEqual(order);
  });

  it('takes the general comments of someone other than the author, without what was asked (#1080)', async () => {
    const pr = await openPr(repo, 'feature/x');
    await repo.code.commentAs(pr.ref, { id: '9', login: 'luis-qa' }, 'Falta el changelog.');
    await repo.code.commentAs(pr.ref, PERSON, 'Lo agrego.');
    tableroMentions.mockResolvedValue([asked]);

    const { trustedFixCandidates } = await findPrsNeedingReview();

    expect(trustedFixCandidates[0].generalComments).toEqual([expect.objectContaining({ kind: 'issue', author: 'luis-qa', body: 'Falta el changelog.' })]);
  });

  it('leaves a non-fork PR with nothing asked out of trustedFixCandidates', async () => {
    await openPr(repo, 'feature/x');

    const { trustedFixCandidates } = await findPrsNeedingReview();

    expect(trustedFixCandidates).toEqual([]);
  });
});

describe('findPrsNeedingReview — an adjustment asked from the tablero (#446)', () => {
  const asked = { id: 31, kind: 'command' as const, body: 'Agregá un test para el total en cero', reactionsEyes: 0, authorLogin: 'ana-dev' };

  it('is a trusted fix on a PR a person opened: ronin pushes it to that branch', async () => {
    const pr = await openPr(repo, 'feature/x');
    tableroMentions.mockResolvedValue([asked]);

    const { trustedFixCandidates, reviewCandidates } = await findPrsNeedingReview();

    expect(trustedFixCandidates).toEqual([{ prNumber: pr.number, headRefName: 'feature/x', trigger: [asked], openThreads: [] }]);
    expect(reviewCandidates).toEqual([]);
    expect(refuseTableroMention).not.toHaveBeenCalled();
  });

  it("is refused on a fork, whose branch ronin can't push to, and doesn't start a review", async () => {
    const pr = await openPr(repo, 'feature/x', { fork: true });
    getLastReviewedSha.mockResolvedValue(pr.head);
    tableroMentions.mockResolvedValue([asked]);

    const { trustedFixCandidates, reviewCandidates } = await findPrsNeedingReview();

    expect(refuseTableroMention).toHaveBeenCalledWith(asked, expect.stringContaining('fork'));
    expect(trustedFixCandidates).toEqual([]);
    expect(reviewCandidates).toEqual([]);
  });
});
