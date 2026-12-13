import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeCode } from '../integrations/fakes/code.js';
import { repoCodeOf } from '../actions/testing.js';

vi.mock('../config/config.js', () => ({ config: { githubLogin: 'ronin' } }));

// ronin's reactions, through the repo's code integration: the fake's
// reactions, as the GitHub one reads and writes them.
const reactionsOf = vi.fn();
const react = vi.fn();
let code: FakeCode;
vi.mock('../integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => repoCodeOf(code, repo) }));
vi.mock('../agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
const eyes = (login: string, at: string) => ({ content: 'eyes', by: { id: login, login }, at: new Date(at) });

let done = new Set<string>();
const recordProcessedComment = vi.fn();
vi.mock('./local-state.js', () => ({
  getProcessedComments: async () => done,
  recordProcessedComment: (...args: unknown[]) => recordProcessedComment(...args),
}));

const { unprocessed, markProcessed } = await import('./processed-comments.js');

const comment = (id: number, createdAt: string, reactionsEyes = 0) => ({ id, kind: 'issue' as const, createdAt, reactionsEyes });

beforeEach(() => {
  done = new Set();
  code = new FakeCode();
  reactionsOf.mockReset().mockResolvedValue([]);
  react.mockReset().mockResolvedValue(undefined);
  code.reactions!.reactionsOf = reactionsOf;
  code.reactions!.react = react;
  recordProcessedComment.mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-20T00:00:00Z'));
});

describe('unprocessed', () => {
  it('leaves out what is recorded as done', async () => {
    done.add('issue-1');
    const result = await unprocessed([comment(1, '2026-10-19T00:00:00Z', 1), comment(2, '2026-10-19T00:00:00Z')]);
    expect(result.map((c) => c.id)).toEqual([2]);
  });

  it("does not take ronin's 👀 on a new comment for done, with nothing read from the state yet: it only says it got it", async () => {
    const result = await unprocessed([comment(3, '2026-10-19T00:00:00Z', 1)]);
    expect(result.map((c) => c.id)).toEqual([3]);
    expect(reactionsOf).not.toHaveBeenCalled();
  });

  it("counts a comment from before the 👀-as-ack switch as done when ronin's 👀 on it predates the switch", async () => {
    reactionsOf.mockImplementation(async (_change, ref: { id: string }) =>
      ref.id === '4' ? [eyes('Ronin', '2026-10-15T00:00:01Z')] : [eyes('ana', '2026-10-15T00:00:01Z'), eyes('ronin', '2026-10-17T00:00:00Z')],
    );

    const result = await unprocessed([comment(4, '2026-10-15T00:00:00Z', 1), comment(5, '2026-10-15T00:00:00Z', 1), comment(6, '2026-10-15T00:00:00Z')]);

    expect(result.map((c) => c.id)).toEqual([5, 6]);
    expect(reactionsOf).toHaveBeenCalledWith(code.changeRef({ repo: 'northwind/shoppingcart' }, 0), {
      connectionId: code.connectionId,
      kind: 'comment',
      id: '4',
    });
  });

  // #370: it used to look the same old comment up again on every tick.
  it('records an old comment it found done, so the next tick does not look it up again', async () => {
    reactionsOf.mockImplementation(async (_change, ref: { id: string }) => (ref.id === '4' ? [eyes('ronin', '2026-10-15T00:00:01Z')] : []));
    await unprocessed([comment(4, '2026-10-15T00:00:00Z', 1), comment(5, '2026-10-15T00:00:00Z', 1)]);
    expect(recordProcessedComment).toHaveBeenCalledTimes(1);
    expect(recordProcessedComment).toHaveBeenCalledWith('issue-4', expect.any(Number));
  });

  it('answers a comment whose 👀 came seconds after the switch (regression: /help on #849)', async () => {
    // Created 01:06:33, ronin's "got it" 👀 at 01:06:35: still to do.
    const result = await unprocessed([comment(6205676051, '2026-10-16T01:06:33Z', 1)]);
    expect(result.map((c) => c.id)).toEqual([6205676051]);
    expect(reactionsOf).not.toHaveBeenCalled();
  });

  it('counts a comment older than half a year as done', async () => {
    expect(await unprocessed([comment(7, '2026-03-01T00:00:00Z')])).toEqual([]);
  });
});

describe('markProcessed', () => {
  it('records the comment and makes sure of its 👀', async () => {
    await markProcessed({ id: 8, kind: 'review', number: 12 });

    expect(recordProcessedComment).toHaveBeenCalledWith('review-8', expect.any(Number));
    expect(react).toHaveBeenCalledWith(
      code.changeRef({ repo: 'northwind/shoppingcart' }, 12),
      { connectionId: code.connectionId, kind: 'comment', id: 'review-comment:8' },
      'eyes',
    );
  });

  it("puts none on a review's own text, nor where the integration has no reactions", async () => {
    await markProcessed({ id: 9, kind: 'review-body' });
    code = new FakeCode({ capabilities: { reactions: false } });
    await markProcessed({ id: 10, kind: 'issue' });

    expect(recordProcessedComment).toHaveBeenCalledTimes(2);
    expect(react).not.toHaveBeenCalled();
  });
});
