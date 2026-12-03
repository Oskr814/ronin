import { describe, it, expect, vi, beforeEach } from 'vitest';

const config = vi.hoisted(() => ({ githubLogin: 'ronin', mode: 'team', dashboard: { url: '' } }));
vi.mock('@platform/config/config.js', () => ({ config }));
const tablero = vi.hoisted(() => ({ mentions: [] as unknown[] }));
vi.mock('@platform/commands/mentions.js', () => ({ tableroMentions: async () => tablero.mentions, tableroIssueCommands: async () => [] }));

const issueComments = vi.fn();
const reviewComments = vi.fn();
const recentPrComments = vi.fn();
const recentIssueComments = vi.fn();
const botReaction = vi.fn();
const replyToComment = vi.fn();
const addReaction = vi.fn();

vi.mock('@platform/github/github.js', () => ({
  listIssueComments: (...args: unknown[]) => issueComments(...args),
  listReviewComments: (...args: unknown[]) => reviewComments(...args),
  listRecentPrComments: (...args: unknown[]) => recentPrComments(...args),
  listRecentIssueComments: (...args: unknown[]) => recentIssueComments(...args),
  hasBotReaction: (...args: unknown[]) => botReaction(...args),
  replyToComment: (...args: unknown[]) => replyToComment(...args),
  addReaction: (...args: unknown[]) => addReaction(...args),
}));

// Done-ness lives in the local state now (processed-comments.ts, tested on
// its own); here it's still read off the 👀, as these tests set it up.
vi.mock('@platform/state/processed-comments.js', () => {
  const done = async (c: { id: number; kind: string; reactionsEyes: number }) => c.reactionsEyes > 0 && Boolean(await botReaction(c.id, c.kind, 'ronin'));
  return {
    unprocessed: async <T extends { id: number; kind: string; reactionsEyes: number }>(cs: T[]) => {
      const flags = await Promise.all(cs.map(done));
      return cs.filter((_, i) => !flags[i]);
    },
    isProcessed: async (c: { id: number; kind: string; reactionsEyes: number }) => (await botReaction(c.id, c.kind, 'ronin')) || done(c),
    markProcessed: (c: { id: number; kind: string }) => addReaction(c.id, c.kind, 'eyes'),
  };
});

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
const db = vi.hoisted(() => ({ value: {} as unknown }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => db.value }));

// Comments another process is acting on right now (see mentions.ts's claimComment).
const takenElsewhere = new Set<string>();
vi.mock('@platform/locks/locks.js', () => ({
  tryLockResource: async (resource: string) => !takenElsewhere.has(resource),
  unlockResource: async () => {},
}));

const launchPreviewWorker = vi.fn();
vi.mock('@domains/previews/preview.js', () => ({ launchPreviewWorker: (...args: unknown[]) => launchPreviewWorker(...args) }));
const applyAutoMergeCommand = vi.fn();
vi.mock('@domains/develop/auto-merge.js', () => ({ applyAutoMergeCommand: (...args: unknown[]) => applyAutoMergeCommand(...args) }));
const repo = vi.hoisted(() => ({ productRepo: 'acme/product', model: {} as { commentOrders?: boolean } }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo }));
const launchConflictsWorker = vi.fn();
vi.mock('@domains/develop/conflicts.js', () => ({ launchConflictsWorker: (...args: unknown[]) => launchConflictsWorker(...args) }));

import { withGithubMemo } from '@platform/github/run-memo.js';
import {
  parseAutoMergeCommand,
  parsePreviewCommand,
  isResolveConflictsCommand,
  findUnprocessedMentions,
  isFixCommentsCommand,
  findTrustedFixCommentsCommand,
  isSpikeCommand,
  parseSpikeCommand,
  findUnprocessedIssueMentions,
  findTrustedSpikeCommand,
  answerPrMentions,
} from '../mentions.js';

beforeEach(() => {
  config.mode = 'team';
  config.dashboard.url = '';
  repo.model = {};
  db.value = {};
  tablero.mentions = [];
  issueComments.mockReset().mockResolvedValue([]);
  reviewComments.mockReset().mockResolvedValue([]);
  botReaction.mockReset().mockResolvedValue(false);
  replyToComment.mockReset().mockResolvedValue(undefined);
  addReaction.mockReset().mockResolvedValue(undefined);
  launchPreviewWorker.mockReset();
  launchConflictsWorker.mockReset();
  applyAutoMergeCommand.mockReset().mockResolvedValue(undefined);
});

describe('parsePreviewCommand', () => {
  it('keeps everything after the command, other lines included, as its arguments', () => {
    expect(parsePreviewCommand('@ronin /preview', 'ronin')).toEqual({ action: 'up' });
    expect(parsePreviewCommand('@ronin /preview backoffice', 'ronin')).toEqual({ action: 'up', args: 'backoffice' });
    expect(parsePreviewCommand('@Ronin /PREVIEW backoffice\nun cliente con 40 catálogos', 'ronin')).toEqual({
      action: 'up',
      args: 'backoffice\nun cliente con 40 catálogos',
    });
  });

  it('reads stop and its synonyms, only on their own', () => {
    expect(parsePreviewCommand('@ronin /preview stop', 'ronin')).toEqual({ action: 'stop' });
    expect(parsePreviewCommand('@ronin /preview OFF ', 'ronin')).toEqual({ action: 'stop' });
    expect(parsePreviewCommand('@ronin /preview down to 3 clientes', 'ronin')).toEqual({ action: 'up', args: 'down to 3 clientes' });
  });

  it('reads /preview-stop and its hyphenated synonyms as stop', () => {
    expect(parsePreviewCommand('@ronin /preview-stop', 'ronin')).toEqual({ action: 'stop' });
    expect(parsePreviewCommand('@ronin /Preview-Off gracias', 'ronin')).toEqual({ action: 'stop' });
    expect(parsePreviewCommand('@ronin /preview-stopped', 'ronin')).toBeNull();
    expect(parsePreviewCommand('@ronin /preview-foo', 'ronin')).toBeNull();
  });

  it('only counts right after the mention, never inside a plain request', () => {
    expect(parsePreviewCommand('@ronin revisá src/domains/previews/card.tsx', 'ronin')).toBeNull();
    expect(parsePreviewCommand('@ronin /preview/card.tsx', 'ronin')).toBeNull();
    expect(parsePreviewCommand('@ronin /previews', 'ronin')).toBeNull();
    expect(parsePreviewCommand('/preview backoffice', 'ronin')).toBeNull();
  });
});

describe('findUnprocessedMentions with /preview', () => {
  it('launches the preview worker, reacts, and keeps the command away from the other flows', async () => {
    issueComments.mockResolvedValue([
      { id: 1, kind: 'issue', body: '@ronin /preview backoffice', reactionsEyes: 0, authorLogin: 'ana' },
      { id: 2, kind: 'issue', body: '@ronin revisá esto', reactionsEyes: 0, authorLogin: 'ana' },
    ]);

    const result = await findUnprocessedMentions(42);
    expect(result.map((c) => c.id)).toEqual([2]);
    expect(launchPreviewWorker).toHaveBeenCalledWith({
      repo: 'acme/product',
      prNumber: 42,
      action: 'up',
      args: 'backoffice',
      comment: { id: 1, kind: 'issue' },
    });
    expect(addReaction).toHaveBeenCalledWith(1, 'issue', 'eyes');
  });

  it('answers in the thread when /preview came in a review comment', async () => {
    reviewComments.mockResolvedValue([{ id: 7, kind: 'review', body: '@ronin /preview stop', reactionsEyes: 0, authorLogin: 'ana' }]);

    await findUnprocessedMentions(42);
    expect(launchPreviewWorker).toHaveBeenCalledWith(expect.objectContaining({ action: 'stop', comment: { id: 7, kind: 'review' } }));
  });

  it('does not react when the worker could not be launched, so the next tick retries', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /preview', reactionsEyes: 0, authorLogin: 'ana' }]);
    launchPreviewWorker.mockImplementation(() => {
      throw new Error('spawn failed');
    });

    expect(await findUnprocessedMentions(42)).toEqual([]);
    expect(addReaction).not.toHaveBeenCalled();
  });
});

describe('isResolveConflictsCommand', () => {
  it('reads the command and its aliases right after the mention', () => {
    expect(isResolveConflictsCommand('@ronin /resolve-conflicts', 'ronin')).toBe(true);
    expect(isResolveConflictsCommand('@Ronin /Resolve-Conflict por favor', 'ronin')).toBe(true);
    expect(isResolveConflictsCommand('@ronin /fix-conflicts', 'ronin')).toBe(true);
    expect(isResolveConflictsCommand('@ronin /conflicts', 'ronin')).toBe(true);
  });

  it('ignores it anywhere else, and paths that only start like it', () => {
    expect(isResolveConflictsCommand('/resolve-conflicts', 'ronin')).toBe(false);
    expect(isResolveConflictsCommand('@ronin mirá /conflicts', 'ronin')).toBe(false);
    expect(isResolveConflictsCommand('@ronin /conflicts/merge.ts', 'ronin')).toBe(false);
    expect(isResolveConflictsCommand('@ronin /conflicts.ts', 'ronin')).toBe(false);
    expect(isResolveConflictsCommand('@ronin /fix-comments', 'ronin')).toBe(false);
  });
});

describe('findUnprocessedMentions with /resolve-conflicts', () => {
  it('launches the conflicts worker, reacts, and keeps the command away from the other flows', async () => {
    reviewComments.mockResolvedValue([
      { id: 3, kind: 'review', body: '@ronin /resolve-conflicts', reactionsEyes: 0, authorLogin: 'ana' },
      { id: 4, kind: 'review', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'ana' },
    ]);

    const result = await findUnprocessedMentions(42);
    expect(result.map((c) => c.id)).toEqual([4]);
    expect(launchConflictsWorker).toHaveBeenCalledWith({ repo: 'acme/product', prNumber: 42, comment: { id: 3, kind: 'review' } });
    expect(addReaction).toHaveBeenCalledWith(3, 'review', 'eyes');
  });

  it('does not react when the worker could not be launched, so the next tick retries', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /resolve-conflicts', reactionsEyes: 0, authorLogin: 'ana' }]);
    launchConflictsWorker.mockImplementation(() => {
      throw new Error('spawn failed');
    });

    expect(await findUnprocessedMentions(42)).toEqual([]);
    expect(addReaction).not.toHaveBeenCalled();
  });
});

describe('parseAutoMergeCommand', () => {
  it('reads it on and off, in its usual spellings', () => {
    expect(parseAutoMergeCommand('@ronin /auto-merge', 'ronin')).toBe('on');
    expect(parseAutoMergeCommand('@Ronin /AutoMerge cuando esté', 'ronin')).toBe('on');
    expect(parseAutoMergeCommand('@ronin /auto-merge off', 'ronin')).toBe('off');
    expect(parseAutoMergeCommand('@ronin /auto-merge Cancel por ahora', 'ronin')).toBe('off');
    expect(parseAutoMergeCommand('@ronin /auto-merge-stop', 'ronin')).toBe('off');
    expect(parseAutoMergeCommand('@ronin /automerge-off', 'ronin')).toBe('off');
    expect(parseAutoMergeCommand('@ronin /auto-merge.', 'ronin')).toBe('on');
    expect(parseAutoMergeCommand('@ronin /auto-merge off.', 'ronin')).toBe('off');
  });

  it('is only the command right after the mention', () => {
    expect(parseAutoMergeCommand('@ronin revisá src/domains/develop/auto-merge.ts', 'ronin')).toBeNull();
    expect(parseAutoMergeCommand('@ronin /auto-merge.ts', 'ronin')).toBeNull();
    expect(parseAutoMergeCommand('@ronin /auto-merged', 'ronin')).toBeNull();
    expect(parseAutoMergeCommand('/auto-merge', 'ronin')).toBeNull();
  });
});

describe('findUnprocessedMentions with /auto-merge', () => {
  it('applies it and keeps it away from the other flows', async () => {
    reviewComments.mockResolvedValue([{ id: 7, kind: 'review', body: '@ronin /auto-merge off', reactionsEyes: 0, authorLogin: 'ana' }]);
    issueComments.mockResolvedValue([{ id: 2, kind: 'issue', body: '@ronin revisá esto', reactionsEyes: 0, authorLogin: 'ana' }]);

    const result = await findUnprocessedMentions(42);
    expect(result.map((c) => c.id)).toEqual([2]);
    expect(applyAutoMergeCommand).toHaveBeenCalledWith(42, expect.objectContaining({ id: 7, kind: 'review' }), 'off');
  });

  it('drops it even when applying failed (no 👀, retried next tick)', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /auto-merge', reactionsEyes: 0, authorLogin: 'ana' }]);
    applyAutoMergeCommand.mockRejectedValue(new Error('gh down'));

    expect(await findUnprocessedMentions(42)).toEqual([]);
  });
});

describe('meta-commands (/help, typos, wrong place)', () => {
  it('answers /help on a PR without handing it to any flow, and marks it processed', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /help', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findUnprocessedMentions(42);

    expect(result).toEqual([]);
    expect(replyToComment).toHaveBeenCalledWith(42, expect.objectContaining({ id: 1 }), expect.stringContaining('/fix-comments'));
    expect(addReaction).toHaveBeenCalledWith(1, 'issue', 'eyes');
  });

  it('leaves a command alone while another process is acting on it', async () => {
    issueComments.mockResolvedValue([{ id: 7, kind: 'issue', body: '@ronin /help', reactionsEyes: 0, authorLogin: 'someone' }]);
    takenElsewhere.add('comment-issue-7');
    try {
      expect(await findUnprocessedMentions(42)).toEqual([]);
      expect(replyToComment).not.toHaveBeenCalled();
    } finally {
      takenElsewhere.clear();
    }
  });

  it('does not answer twice a command another process answered after this one listed it', async () => {
    // Listed without 👀, but by the time this process takes it, it has one.
    issueComments.mockResolvedValue([{ id: 8, kind: 'issue', body: '@ronin /help', reactionsEyes: 0, authorLogin: 'someone' }]);
    botReaction.mockResolvedValueOnce(true);

    expect(await findUnprocessedMentions(42)).toEqual([]);
    expect(replyToComment).not.toHaveBeenCalled();
    expect(addReaction).not.toHaveBeenCalled();
  });

  it('suggests the closest command for a typo, replying inside an inline thread', async () => {
    reviewComments.mockResolvedValue([{ id: 5, kind: 'review', body: '@ronin /fix-coments', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findUnprocessedMentions(42);

    expect(result).toEqual([]);
    expect(replyToComment).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ id: 5, kind: 'review' }),
      expect.stringContaining('¿Quisiste decir `/fix-comments`?'),
    );
  });

  it('treats /spike on a PR as a command in the wrong place', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findUnprocessedMentions(42);

    expect(result).toEqual([]);
    expect(replyToComment).toHaveBeenCalledWith(42, expect.anything(), expect.stringContaining('`/spike` solo funciona en issues'));
  });

  it('treats /fix-comments on a plain issue as a command in the wrong place', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findUnprocessedIssueMentions(7);

    expect(result).toEqual([]);
    expect(replyToComment).toHaveBeenCalledWith(7, expect.anything(), expect.stringContaining('`/fix-comments` solo funciona en pull requests'));
  });

  it('lets a real command and free text through untouched', async () => {
    issueComments.mockResolvedValue([
      { id: 1, kind: 'issue', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' },
      { id: 2, kind: 'issue', body: '@ronin revisá /src/foo.ts por favor', reactionsEyes: 0, authorLogin: 'someone' },
    ]);

    const result = await findUnprocessedMentions(42);

    expect(result.map((c) => c.id)).toEqual([1, 2]);
    expect(replyToComment).not.toHaveBeenCalled();
  });

  it('drops a meta-command even when the reply fails, without marking it processed', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /help', reactionsEyes: 0, authorLogin: 'someone' }]);
    replyToComment.mockRejectedValue(new Error('gh exploded'));

    const result = await findUnprocessedMentions(42);

    expect(result).toEqual([]);
    expect(addReaction).not.toHaveBeenCalled();
  });

  it("ignores ronin's own comments, even when they mention it", async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: 'Podés usar `@ronin /fix-comments`', reactionsEyes: 0, authorLogin: 'Ronin' }]);

    const result = await findUnprocessedMentions(42);

    expect(result).toEqual([]);
    expect(replyToComment).not.toHaveBeenCalled();
  });
});

describe('findUnprocessedMentions', () => {
  it('returns an issue comment that mentions the handle and has no reactions yet', async () => {
    issueComments.mockResolvedValue([
      { id: 1, kind: 'issue', body: 'hey @ronin can you check this?', reactionsEyes: 0 },
      { id: 2, kind: 'issue', body: 'no mention here', reactionsEyes: 0 },
    ]);

    const result = await findUnprocessedMentions(42);
    expect(result).toEqual([{ id: 1, kind: 'issue', body: 'hey @ronin can you check this?', reactionsEyes: 0 }]);
  });

  it('matches the handle case-insensitively', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@Ronin please review', reactionsEyes: 0 }]);

    const result = await findUnprocessedMentions(42);
    expect(result).toHaveLength(1);
  });

  it('includes inline review comments that mention the handle', async () => {
    reviewComments.mockResolvedValue([{ id: 5, kind: 'review', body: '@ronin fijate esta línea', reactionsEyes: 0 }]);

    const result = await findUnprocessedMentions(42);
    expect(result).toEqual([{ id: 5, kind: 'review', body: '@ronin fijate esta línea', reactionsEyes: 0 }]);
  });

  it("includes a review's own text that mentions the handle (#351)", async () => {
    reviewComments.mockResolvedValue([{ id: 8, kind: 'review-body', body: '@ronin respondí en los hilos', reactionsEyes: 0 }]);

    const result = await findUnprocessedMentions(42);
    expect(result).toEqual([{ id: 8, kind: 'review-body', body: '@ronin respondí en los hilos', reactionsEyes: 0 }]);
  });

  it('excludes a mention already reacted to by the bot', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin revisá esto', reactionsEyes: 1 }]);
    botReaction.mockResolvedValue(true);

    const result = await findUnprocessedMentions(42);
    expect(result).toEqual([]);
    expect(botReaction).toHaveBeenCalledWith(1, 'issue', 'ronin');
  });

  it('includes a mention with reactions from other users but not the bot', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin revisá esto', reactionsEyes: 1 }]);
    botReaction.mockResolvedValue(false);

    const result = await findUnprocessedMentions(42);
    expect(result).toHaveLength(1);
  });

  it('does not match a longer handle sharing the same prefix', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: 'cc @roninic-bot', reactionsEyes: 0 }]);

    const result = await findUnprocessedMentions(42);
    expect(result).toEqual([]);
  });

  it('skips the extra reaction lookup when reactionsEyes is 0', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin revisá esto', reactionsEyes: 0 }]);

    await findUnprocessedMentions(42);
    expect(botReaction).not.toHaveBeenCalled();
  });
});

describe('isFixCommentsCommand', () => {
  it('matches the /fix-comments command', () => {
    expect(isFixCommentsCommand('@ronin-agent /fix-comments')).toBe(true);
  });

  it('matches the command case-insensitively', () => {
    expect(isFixCommentsCommand('@ronin-agent /FIX-Comments por favor')).toBe(true);
  });

  it('does not match a plain mention without the command', () => {
    expect(isFixCommentsCommand('@ronin-agent fijate este comentario')).toBe(false);
  });
});

describe('findTrustedFixCommentsCommand', () => {
  it('returns a /fix-comments issue comment from any author with a real login', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findTrustedFixCommentsCommand(42);
    expect(result).toEqual([{ id: 1, kind: 'issue', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }]);
  });

  it('excludes a comment that does not carry the command', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin can you take a look?', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findTrustedFixCommentsCommand(42);
    expect(result).toEqual([]);
  });

  it('includes an inline review comment carrying the command', async () => {
    reviewComments.mockResolvedValue([{ id: 5, kind: 'review', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findTrustedFixCommentsCommand(42);
    expect(result).toEqual([{ id: 5, kind: 'review', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }]);
  });

  it('excludes a command already reacted to by the bot', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /fix-comments', reactionsEyes: 1, authorLogin: 'someone' }]);
    botReaction.mockResolvedValue(true);

    const result = await findTrustedFixCommentsCommand(42);
    expect(result).toEqual([]);
  });

  it('excludes a comment with no author (deleted/ghost account)', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: '' }]);

    const result = await findTrustedFixCommentsCommand(42);
    expect(result).toEqual([]);
  });
});

describe('isSpikeCommand', () => {
  it('matches the /spike command', () => {
    expect(isSpikeCommand('@ronin /spike backoffice')).toBe(true);
  });

  it('matches the command case-insensitively', () => {
    expect(isSpikeCommand('@ronin /SPIKE backoffice')).toBe(true);
  });

  it('does not match a plain mention without the command', () => {
    expect(isSpikeCommand('@ronin can you look at this?')).toBe(false);
  });
});

describe('parseSpikeCommand', () => {
  it('parses the app_name with no instruction', () => {
    expect(parseSpikeCommand('@ronin /spike backoffice')).toEqual({ appName: 'backoffice', instruction: undefined });
  });

  it('parses the app_name with a trailing instruction', () => {
    expect(parseSpikeCommand('@ronin /spike backoffice mirá el flujo de checkout')).toEqual({
      appName: 'backoffice',
      instruction: 'mirá el flujo de checkout',
    });
  });

  it('trims surrounding whitespace off the instruction', () => {
    expect(parseSpikeCommand('/spike backoffice   revisá esto   ')).toEqual({
      appName: 'backoffice',
      instruction: 'revisá esto',
    });
  });

  it('returns null when there is no app_name at all', () => {
    expect(parseSpikeCommand('@ronin /spike')).toBeNull();
  });

  it('returns null when the command is absent', () => {
    expect(parseSpikeCommand('@ronin can you take a look?')).toBeNull();
  });
});

describe('findUnprocessedIssueMentions', () => {
  it('returns an issue comment that mentions the handle and has no reactions yet', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 0 }]);

    const result = await findUnprocessedIssueMentions(500);
    expect(result).toEqual([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 0 }]);
  });

  it('never calls listReviewComments — a plain issue has no inline review comments', async () => {
    issueComments.mockResolvedValue([]);

    await findUnprocessedIssueMentions(500);
    expect(reviewComments).not.toHaveBeenCalled();
  });

  it('excludes a mention already reacted to by the bot', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 1 }]);
    botReaction.mockResolvedValue(true);

    const result = await findUnprocessedIssueMentions(500);
    expect(result).toEqual([]);
  });
});

describe('findTrustedSpikeCommand', () => {
  it('returns a /spike issue comment from any author with a real login', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findTrustedSpikeCommand(500);
    expect(result).toEqual([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 0, authorLogin: 'someone' }]);
  });

  it('excludes a comment that does not carry the command', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin can you take a look?', reactionsEyes: 0, authorLogin: 'someone' }]);

    const result = await findTrustedSpikeCommand(500);
    expect(result).toEqual([]);
  });

  it('excludes a comment with no author (deleted/ghost account)', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /spike backoffice', reactionsEyes: 0, authorLogin: '' }]);

    const result = await findTrustedSpikeCommand(500);
    expect(result).toEqual([]);
  });
});

describe('parseExploreCommand', () => {
  it('reads the app and an optional function count, capped at 10', async () => {
    const { parseExploreCommand, isExploreCommand } = await import('../mentions.js');
    expect(parseExploreCommand('@ronin /explore backoffice')).toEqual({ appName: 'backoffice' });
    expect(parseExploreCommand('@ronin /explore backoffice 2')).toEqual({ appName: 'backoffice', maxFunctions: 2 });
    expect(parseExploreCommand('@ronin /explore backoffice 50')).toEqual({ appName: 'backoffice', maxFunctions: 10 });
    expect(parseExploreCommand('@ronin /explore')).toBeNull();
    expect(isExploreCommand('@ronin /explore backoffice')).toBe(true);
    expect(isExploreCommand('@ronin /explorer')).toBe(false);
  });
});

describe('parseSpecCommand', () => {
  it('reads the app and an optional instruction, and is told apart from other commands', async () => {
    const { parseSpecCommand, isSpecCommand } = await import('../mentions.js');
    expect(parseSpecCommand('@ronin /spec backoffice')).toEqual({ appName: 'backoffice', instruction: undefined });
    expect(parseSpecCommand('@ronin /spec backoffice que bodega pueda escanear')).toEqual({ appName: 'backoffice', instruction: 'que bodega pueda escanear' });
    expect(parseSpecCommand('@ronin /spec')).toBeNull();
    expect(isSpecCommand('@ronin /specs')).toBe(false);
  });
});

describe('parsePrototypeCommand', () => {
  it('reads the app and what to show, and is told apart from other commands', async () => {
    const { parsePrototypeCommand, isPrototypeCommand } = await import('../mentions.js');

    expect(parsePrototypeCommand('@ronin /prototype backoffice')).toEqual({ appName: 'backoffice', instruction: undefined });
    expect(parsePrototypeCommand('@ronin /prototype backoffice el botón arriba\ny en el teléfono')).toEqual({
      appName: 'backoffice',
      instruction: 'el botón arriba\ny en el teléfono',
    });
    expect(parsePrototypeCommand('@ronin /prototype')).toBeNull();
    expect(isPrototypeCommand('@ronin /prototypes')).toBe(false);
  });
});

describe('findTrustedIssueCommands', () => {
  const c = (id: number, body: string, authorLogin = 'someone') => ({ id, kind: 'issue' as const, body, reactionsEyes: 0, authorLogin });

  it('puts each command mention in exactly one bucket, and answers a mention with no command', async () => {
    const { findTrustedIssueCommands } = await import('../mentions.js');
    issueComments.mockResolvedValue([
      c(1, '@ronin /spike backoffice'),
      c(2, '@ronin /explore backoffice'),
      c(3, '@ronin /spec backoffice'),
      c(4, '@ronin /prototype backoffice el modal más ancho'),
      c(5, '@ronin esto aplica sobre otras vistas, propongo definir este estándar'),
      c(6, 'sin mención, no cuenta'),
    ]);

    const commands = await findTrustedIssueCommands(500);

    expect(commands.spike.map((m) => m.id)).toEqual([1]);
    expect(commands.explore.map((m) => m.id)).toEqual([2]);
    expect(commands.spec.map((m) => m.id)).toEqual([3]);
    expect(commands.prototype.map((m) => m.id)).toEqual([4]);
    expect(replyToComment).toHaveBeenCalledTimes(1);
    expect(replyToComment).toHaveBeenCalledWith(500, expect.objectContaining({ id: 5 }), expect.stringContaining('asígname el issue'));
    expect(addReaction).toHaveBeenCalledWith(5, 'issue', 'eyes');
  });

  it('leaves a mention without a real author unanswered, like every command', async () => {
    const { findTrustedIssueCommands } = await import('../mentions.js');
    issueComments.mockResolvedValue([c(5, '@ronin cambiá el alcance', '')]);

    await findTrustedIssueCommands(500);

    expect(replyToComment).not.toHaveBeenCalled();
  });
});

// #370: in a tick's run, the mentions come from the repo's recent comments,
// read once for the whole repo, not from three calls per PR.
describe("findUnprocessedMentions in a tick's run", () => {
  beforeEach(() => {
    issueComments.mockReset().mockResolvedValue([]);
    reviewComments.mockReset().mockResolvedValue([]);
    recentPrComments.mockReset().mockResolvedValue([]);
    recentIssueComments.mockReset().mockResolvedValue([]);
    botReaction.mockReset().mockResolvedValue(false);
  });

  it("reads the recent comments, not the PR's own", async () => {
    recentPrComments.mockResolvedValue([{ id: 2, kind: 'issue', body: '@ronin revisá esto', reactionsEyes: 0, authorLogin: 'ana' }]);

    const result = await withGithubMemo(() => findUnprocessedMentions(42));

    expect(result.map((c) => c.id)).toEqual([2]);
    expect(recentPrComments).toHaveBeenCalledWith(42);
    expect(issueComments).not.toHaveBeenCalled();
    expect(reviewComments).not.toHaveBeenCalled();
  });

  it('takes the whole thread of an inline mention still to answer from the PR', async () => {
    const partial = {
      id: 9,
      kind: 'review',
      body: '@ronin ¿y esto?',
      reactionsEyes: 0,
      authorLogin: 'ana',
      thread: { path: 'a.ts', line: 3, diffHunk: '', comments: [{ id: 9, authorLogin: 'ana', body: '@ronin ¿y esto?' }] },
    };
    const whole = {
      ...partial,
      thread: { ...partial.thread, comments: [{ id: 5, authorLogin: 'luis', body: 'Esto falla con 0' }, ...partial.thread.comments] },
    };
    recentPrComments.mockResolvedValue([partial]);
    reviewComments.mockResolvedValue([whole]);

    const [mention] = await withGithubMemo(() => findUnprocessedMentions(42));

    expect(mention.thread?.comments.map((c) => c.id)).toEqual([5, 9]);
  });

  it('reads nothing more when there is no inline mention to answer', async () => {
    recentPrComments.mockResolvedValue([{ id: 2, kind: 'issue', body: 'sin mención', reactionsEyes: 0, authorLogin: 'ana' }]);
    await withGithubMemo(() => findUnprocessedMentions(42));
    expect(reviewComments).not.toHaveBeenCalled();
  });

  it("reads an issue's mentions from the recent comments too, with no call of its own", async () => {
    recentIssueComments.mockResolvedValue([{ id: 3, kind: 'issue', body: '@ronin ayuda', reactionsEyes: 0, authorLogin: 'ana' }]);
    const inRun = await withGithubMemo(() => findUnprocessedIssueMentions(7));
    expect(inRun.map((c) => c.id)).toEqual([3]);
    expect(issueComments).not.toHaveBeenCalled();
  });

  it("outside a run, reads the PR's own comments as before", async () => {
    await findUnprocessedMentions(42);
    expect(issueComments).toHaveBeenCalledWith(42);
    expect(reviewComments).toHaveBeenCalledWith(42);
    expect(recentPrComments).not.toHaveBeenCalled();
  });
});

// #370: in the run of an event about a comment, the comment it brought.
describe('findUnprocessedMentions in the run of an event', () => {
  beforeEach(() => {
    issueComments.mockReset().mockResolvedValue([]);
    reviewComments.mockReset().mockResolvedValue([]);
    recentPrComments.mockReset().mockResolvedValue([]);
    recentIssueComments.mockReset().mockResolvedValue([]);
    botReaction.mockReset().mockResolvedValue(false);
  });
  const brought = (number: number, comment: object) => [{ number, comment: { reactionsEyes: 0, authorLogin: 'ana', ...comment } as never }];

  it('looks only at the comment it brought for that PR, with no call at all', async () => {
    const result = await withGithubMemo(() => findUnprocessedMentions(42), brought(42, { id: 2, kind: 'issue', body: '@ronin revisá esto' }));
    expect(result.map((c) => c.id)).toEqual([2]);
    expect(recentPrComments).not.toHaveBeenCalled();
    expect(issueComments).not.toHaveBeenCalled();
  });

  it('reads another PR of the same run as usual', async () => {
    await withGithubMemo(() => findUnprocessedMentions(43), brought(42, { id: 2, kind: 'issue', body: '@ronin revisá esto' }));
    expect(recentPrComments).toHaveBeenCalledWith(43);
  });

  it('takes the whole thread of an inline comment it brought from the PR', async () => {
    const thread = (ids: number[]) => ({ path: 'a.ts', line: 3, diffHunk: '', comments: ids.map((id) => ({ id, authorLogin: 'ana', body: 'x' })) });
    reviewComments.mockResolvedValue([{ id: 9, kind: 'review', body: '@ronin ¿y esto?', reactionsEyes: 0, authorLogin: 'ana', thread: thread([5, 9]) }]);
    const [mention] = await withGithubMemo(
      () => findUnprocessedMentions(42),
      brought(42, { id: 9, kind: 'review', body: '@ronin ¿y esto?', thread: thread([9]) }),
    );
    expect(mention.thread?.comments.map((c) => c.id)).toEqual([5, 9]);
  });

  it("finds an issue's command in the comment it brought", async () => {
    const result = await withGithubMemo(() => findUnprocessedIssueMentions(7), brought(7, { id: 3, kind: 'issue', body: '@ronin ayuda' }));
    expect(result.map((c) => c.id)).toEqual([3]);
    expect(recentIssueComments).not.toHaveBeenCalled();
  });
});

describe('in personal mode, without orders in comments (#503)', () => {
  const asked = { id: 9, kind: 'command', body: 'Que el total redondee', reactionsEyes: 0, authorLogin: 'ana', createdAt: '' };

  it("takes on a PR only what was asked from the dashboard, without reading GitHub's comments", async () => {
    config.mode = 'personal';
    tablero.mentions = [asked];

    const found = await findUnprocessedMentions(42);

    expect(found).toEqual([asked]);
    expect(issueComments).not.toHaveBeenCalled();
    expect(reviewComments).not.toHaveBeenCalled();
  });

  it('reads no order on an issue, whoever mentions the account', async () => {
    config.mode = 'personal';
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /spike webapp', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);

    const found = await findUnprocessedIssueMentions(7);

    expect(found).toEqual([]);
    expect(issueComments).not.toHaveBeenCalled();
  });
});

describe('a team project without orders in comments (§8 step 4)', () => {
  const asked = { id: 9, kind: 'command', body: 'Que el total redondee', reactionsEyes: 0, authorLogin: 'ana', createdAt: '' };

  beforeEach(() => {
    repo.model = { commentOrders: false };
    config.dashboard.url = 'https://tablero.example';
  });

  it('answers a mention on a PR once, with where to ask, and takes only what came from the tablero', async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /preview webapp', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);
    tablero.mentions = [asked];

    const found = await findUnprocessedMentions(42);

    expect(found).toEqual([asked]);
    expect(launchPreviewWorker).not.toHaveBeenCalled();
    expect(replyToComment).toHaveBeenCalledTimes(1);
    expect(replyToComment.mock.calls[0][2]).toContain(
      'pídelo desde el tablero de ronin, en [la ficha de este pull request](https://tablero.example/acme/product/pull/42)',
    );
    expect(addReaction).toHaveBeenCalledWith(1, 'issue', 'eyes');
  });

  it('answers an inline mention in its thread, as any other', async () => {
    reviewComments.mockResolvedValue([{ id: 5, kind: 'review', body: '@ronin arreglá esto', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);

    const found = await findUnprocessedMentions(42);

    expect(found).toEqual([]);
    expect(replyToComment).toHaveBeenCalledWith(42, expect.objectContaining({ id: 5, kind: 'review' }), expect.stringContaining('Ya no leo pedidos'));
  });

  it("doesn't answer a mention it already answered", async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /help', reactionsEyes: 1, authorLogin: 'beto', createdAt: '' }]);
    botReaction.mockResolvedValue(true);

    await findUnprocessedMentions(42);

    expect(replyToComment).not.toHaveBeenCalled();
  });

  it("leaves a mention whose answer failed for the next pass, so it's answered then", async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin /help', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);
    replyToComment.mockRejectedValue(new Error('502'));

    await findUnprocessedMentions(42);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it('reads no order on an issue, and answers with the issue on the tablero', async () => {
    issueComments.mockResolvedValue([{ id: 3, kind: 'issue', body: '@ronin /spike webapp', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);

    const found = await findUnprocessedIssueMentions(7);

    expect(found).toEqual([]);
    expect(replyToComment.mock.calls[0][2]).toContain('(https://tablero.example/acme/product/issues/7)');
    expect(replyToComment.mock.calls[0][2]).not.toContain('reviews');
  });

  it('keeps taking them without a database, where the tablero writes its actions as comments', async () => {
    db.value = null;
    issueComments.mockResolvedValue([{ id: 3, kind: 'issue', body: '@ronin /spike webapp', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);

    const found = await findUnprocessedIssueMentions(7);

    expect(found.map((c) => c.id)).toEqual([3]);
    expect(replyToComment).not.toHaveBeenCalled();
  });

  it("only answers a PR's mentions for the planner, leaving what came from the tablero to it", async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin cambiá el botón', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);
    tablero.mentions = [asked];

    await answerPrMentions(42);

    expect(replyToComment).toHaveBeenCalledTimes(1);
    expect(addReaction).toHaveBeenCalledWith(1, 'issue', 'eyes');
  });

  it("doesn't touch a PR's mentions where orders in comments are read, nor in personal mode", async () => {
    issueComments.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin cambiá el botón', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);
    repo.model = {};
    await answerPrMentions(42);
    repo.model = { commentOrders: false };
    config.mode = 'personal';

    await answerPrMentions(42);

    expect(issueComments).not.toHaveBeenCalled();
    expect(replyToComment).not.toHaveBeenCalled();
  });

  it('still takes the orders of a project without the mark', async () => {
    repo.model = {};
    issueComments.mockResolvedValue([{ id: 3, kind: 'issue', body: '@ronin /spike webapp', reactionsEyes: 0, authorLogin: 'beto', createdAt: '' }]);

    const found = await findUnprocessedIssueMentions(7);

    expect(found.map((c) => c.id)).toEqual([3]);
    expect(replyToComment).not.toHaveBeenCalled();
  });
});
