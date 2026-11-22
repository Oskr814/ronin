import { describe, it, expect, vi, beforeEach } from 'vitest';

const pendingReview = vi.fn();
const submitReview = vi.fn();
const commentOnIssue = vi.fn();
const discardReview = vi.fn();
const closePr = vi.fn();
const closeIssue = vi.fn();
vi.mock('@platform/github/github-as-user.js', () => ({
  pendingReview: (...args: unknown[]) => pendingReview(...args),
  submitReview: (...args: unknown[]) => submitReview(...args),
  commentOnIssue: (...args: unknown[]) => commentOnIssue(...args),
  discardReview: (...args: unknown[]) => discardReview(...args),
  closePr: (...args: unknown[]) => closePr(...args),
  closeIssue: (...args: unknown[]) => closeIssue(...args),
}));

const recordOwnApproval = vi.fn();
const sweepOwnApproved = vi.fn();
vi.mock('../commands/auto-merge.js', () => ({ sweepOwnApproved: (...args: unknown[]) => sweepOwnApproved(...args) }));
vi.mock('@platform/state/local-state.js', () => ({ recordOwnApproval: (...args: unknown[]) => recordOwnApproval(...args) }));

const { DecisionError, decidable, runDecision } = await import('./decision.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const SESSION = { login: 'oskr814', token: 'gho_user' };
const SHA = 'b'.repeat(40);
const FILES = { fetchedAt: '', prId: 'PR_1', author: 'ronin-agent', headSha: SHA, baseSha: 'c'.repeat(40), files: [], threads: [] };
import type { Discussion } from '@platform/github/github.js';

const PR: Discussion = {
  number: 918,
  title: 't',
  body: '',
  author: 'ronin-agent',
  createdAt: '',
  url: '',
  state: 'OPEN',
  isDraft: false,
  labels: [],
  comments: [],
  mergeable: 'MERGEABLE',
};
const target = (pr: Partial<Discussion> = {}) => ({ prNumber: 918, issueNumber: 912, files: FILES, pr: { ...PR, ...pr } });
const run = (body: Record<string, unknown>, pr: Partial<Discussion> = {}) => runDecision(ENTRY, target(pr), SESSION, body, 'ronin-agent');
const PENDING = { id: 'PRR_1', threads: [] };

beforeEach(() => {
  pendingReview.mockReset().mockResolvedValue(null);
  submitReview.mockReset().mockResolvedValue({ url: 'review' });
  commentOnIssue.mockReset().mockResolvedValue({ id: 1, url: 'comment' });
  discardReview.mockReset().mockResolvedValue(undefined);
  closePr.mockReset().mockResolvedValue({ url: 'pr' });
  closeIssue.mockReset().mockResolvedValue({ url: 'issue' });
  recordOwnApproval.mockReset().mockResolvedValue(undefined);
  sweepOwnApproved.mockReset().mockResolvedValue(undefined);
});

describe('decidable', () => {
  it("is for every open PR that isn't a draft, whoever opened it", () => {
    expect(decidable(PR)).toBe(true);
    expect(decidable({ ...PR, state: 'MERGED' })).toBe(false);
    expect(decidable({ ...PR, isDraft: true })).toBe(false);
  });

  it('is for the spec ronin wrote even while an older one is still a draft: approving it is the go', () => {
    expect(decidable({ ...PR, isDraft: true, headRefName: 'ronin/912/spec' })).toBe(true);
    expect(decidable({ ...PR, isDraft: true, headRefName: 'ronin/912/slice-1' })).toBe(false);
  });
});

describe('runDecision on a spec ronin wrote', () => {
  const SPEC = { headRefName: 'ronin/912/spec' };

  it('approves it and nothing else: the approval is what starts it, without /auto-merge', async () => {
    const done = await run({ decision: 'approve' }, SPEC);
    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', { prId: 'PR_1', commitId: SHA, event: 'APPROVE', body: '' });
    expect(commentOnIssue).not.toHaveBeenCalled();
    expect(done).toEqual({ url: 'review' });
  });

  it('sends the line comments as a review that mentions ronin, which the spec conversation answers', async () => {
    pendingReview.mockResolvedValue(PENDING);
    await run({ decision: 'adjust', text: 'sumá los clientes sin pedidos' }, SPEC);
    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', {
      prId: 'PR_1',
      commitId: SHA,
      pendingId: 'PRR_1',
      event: 'COMMENT',
      body: '@ronin-agent sumá los clientes sin pedidos',
    });
    expect(commentOnIssue).not.toHaveBeenCalled();
    await run({ decision: 'adjust', text: '' }, SPEC);
    expect(submitReview).toHaveBeenLastCalledWith(
      'gho_user',
      'acme/product',
      expect.objectContaining({ body: '@ronin-agent atiende los comentarios de esta revisión.' }),
    );
  });

  it('asks for an adjustment without line comments with a plain mention, as on any PR', async () => {
    await run({ decision: 'adjust', text: 'separá los clientes' }, SPEC);
    expect(commentOnIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 918, '@ronin-agent separá los clientes');
  });
});

describe('runDecision', () => {
  it("refuses a draft, and a decision that doesn't exist", async () => {
    await expect(run({ decision: 'approve' }, { isDraft: true })).rejects.toThrow(DecisionError);
    await expect(run({ decision: 'merge' })).rejects.toThrow('no existe esa decisión');
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('approves and asks ronin for the auto-merge, as the person', async () => {
    expect(await run({ decision: 'approve' })).toEqual({ url: 'review', autoMergeUrl: 'comment' });
    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', { prId: 'PR_1', commitId: SHA, event: 'APPROVE', body: '' });
    expect(commentOnIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 918, '@ronin-agent /auto-merge');
  });

  it("sends the pending comments with the approval, and leaves the auto-merge alone when it's on or can't merge", async () => {
    pendingReview.mockResolvedValue(PENDING);
    expect(await run({ decision: 'approve' }, { labels: ['ronin:auto-merge'] })).toEqual({ url: 'review' });
    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', expect.objectContaining({ pendingId: 'PRR_1', event: 'APPROVE' }));
    await run({ decision: 'approve' }, { mergeable: 'CONFLICTING' });
    expect(commentOnIssue).not.toHaveBeenCalled();
  });

  it('asks for an adjustment with a mention: the review-request flow', async () => {
    expect(await run({ decision: 'adjust', text: ' sin dirección, estimá el envío ' })).toEqual({ id: 1, url: 'comment' });
    expect(commentOnIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 918, '@ronin-agent sin dirección, estimá el envío');
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('sends the line comments as a review and /fix-comments with the text, when there are some', async () => {
    pendingReview.mockResolvedValue(PENDING);
    await run({ decision: 'adjust', text: 'y un test' });
    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', { prId: 'PR_1', commitId: SHA, pendingId: 'PRR_1', event: 'COMMENT', body: '' });
    expect(commentOnIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 918, '@ronin-agent /fix-comments\n\ny un test');
    await run({ decision: 'adjust' });
    expect(commentOnIssue).toHaveBeenLastCalledWith('gho_user', 'acme/product', 918, '@ronin-agent /fix-comments');
  });

  it('refuses an empty adjustment, and one that reads as a command', async () => {
    await expect(run({ decision: 'adjust', text: '  ' })).rejects.toThrow('escribe qué debería cambiar ronin');
    await expect(run({ decision: 'adjust', text: '/auto-merge' })).rejects.toThrow('usa Acciones');
    expect(commentOnIssue).not.toHaveBeenCalled();
  });

  it('answers the questions with a mention, leaving the pending comments of Archivos alone', async () => {
    pendingReview.mockResolvedValue(PENDING);
    expect(await run({ decision: 'answer', text: 'Respuestas:\n1. ¿Sí?\n   Respuesta: Sí' })).toEqual({ id: 1, url: 'comment' });
    expect(commentOnIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 918, '@ronin-agent Respuestas:\n1. ¿Sí?\n   Respuesta: Sí');
    expect(submitReview).not.toHaveBeenCalled();
    await expect(run({ decision: 'answer', text: ' ' })).rejects.toThrow('al menos una respuesta');
  });

  it('closes the PR with its reason, dropping the pending review, and the issue only when asked', async () => {
    pendingReview.mockResolvedValue(PENDING);
    expect(await run({ decision: 'close', text: 'otro enfoque' })).toEqual({ url: 'pr' });
    expect(commentOnIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 918, 'otro enfoque');
    expect(discardReview).toHaveBeenCalledWith('gho_user', 'acme/product', 'PRR_1');
    expect(closePr).toHaveBeenCalledWith('gho_user', 'acme/product', 918);
    expect(closeIssue).not.toHaveBeenCalled();
    expect(await run({ decision: 'close', closeIssue: true })).toEqual({ url: 'pr', issueUrl: 'issue' });
    expect(closeIssue).toHaveBeenCalledWith('gho_user', 'acme/product', 912);
    expect(commentOnIssue).toHaveBeenCalledTimes(1);
  });
});

// With the person's pending review as the dashboard keeps it (#504).
describe('runDecision with the pending review kept', () => {
  const kept = (pending: typeof PENDING | null, body: Record<string, unknown>) => runDecision(ENTRY, { ...target(), pending }, SESSION, body, 'ronin-agent');

  it('approves with it, without asking GitHub for it', async () => {
    await kept(PENDING, { decision: 'approve' });

    expect(pendingReview).not.toHaveBeenCalled();
    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', expect.objectContaining({ pendingId: 'PRR_1', event: 'APPROVE' }));
  });

  it('approves again with the one GitHub has, when the one kept was sent on github.com meanwhile', async () => {
    submitReview.mockRejectedValueOnce(new Error('Could not resolve to a node with the global id of PRR_1'));
    pendingReview.mockResolvedValue(null);

    expect(await kept(PENDING, { decision: 'approve' })).toEqual({ url: 'review', autoMergeUrl: 'comment' });

    expect(submitReview).toHaveBeenCalledTimes(2);
    expect(submitReview).toHaveBeenLastCalledWith('gho_user', 'acme/product', { prId: 'PR_1', commitId: SHA, event: 'APPROVE', body: '' });
  });

  it('drops the pending review before writing the reason, so a stale one is found out before anything is written', async () => {
    await kept(PENDING, { decision: 'close', text: 'otro enfoque' });

    expect(discardReview.mock.invocationCallOrder[0]).toBeLessThan(commentOnIssue.mock.invocationCallOrder[0]);
  });

  it("doesn't read it for an answer, which never carries it", async () => {
    await run({ decision: 'answer', text: 'Sí' });

    expect(pendingReview).not.toHaveBeenCalled();
  });
});

describe("runDecision on one's own PR, with ronin working as oneself (#658)", () => {
  const own = (body: Record<string, unknown>, bot = 'oskr814') => runDecision(ENTRY, target({ author: 'oskr814' }), SESSION, body, bot);

  it('keeps the approval in ronin on the head looked at, and tries the merge, without GitHub approving or a label', async () => {
    const result = await own({ decision: 'approve' });

    expect(result).toEqual({ approvedHere: true });
    expect(submitReview).not.toHaveBeenCalled();
    expect(recordOwnApproval).toHaveBeenCalledWith(918, { sha: SHA, by: 'oskr814', at: expect.any(String) });
    expect(sweepOwnApproved).toHaveBeenCalled();
    expect(commentOnIssue).not.toHaveBeenCalled();
  });

  it('sends the pending comments as a plain review', async () => {
    pendingReview.mockResolvedValue(PENDING);

    await own({ decision: 'approve' });

    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', { prId: 'PR_1', commitId: SHA, pendingId: 'PRR_1', event: 'COMMENT', body: '' });
    expect(recordOwnApproval).toHaveBeenCalled();
  });

  it("approves on GitHub when ronin is another account: a person's own PR in team mode keeps GitHub's rule", async () => {
    await own({ decision: 'approve' }, 'ronin-agent');

    expect(submitReview).toHaveBeenCalledWith('gho_user', 'acme/product', expect.objectContaining({ event: 'APPROVE' }));
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });
});
