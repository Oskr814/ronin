import { createHmac } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { verifyAnySignature, verifySignature, scopeForEvent, ackTarget, commentOf } from './events.js';

const SECRET = 'test-secret';

function sign(body: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('verifyAnySignature (#610)', () => {
  it("accepts the repos' webhooks and the GitHub App's, each with its secret, and no empty secret", () => {
    const body = Buffer.from('{"hello":"world"}');

    expect(verifyAnySignature(body, sign(body.toString()), [SECRET, 'de-la-app'])).toBe(true);
    expect(verifyAnySignature(body, sign(body.toString(), 'de-la-app'), [SECRET, 'de-la-app'])).toBe(true);
    expect(verifyAnySignature(body, sign(body.toString(), 'otra'), [SECRET, 'de-la-app'])).toBe(false);
    expect(verifyAnySignature(body, sign(body.toString(), ''), ['', ''])).toBe(false);
  });
});

describe('verifySignature', () => {
  it('accepts a correctly signed body', () => {
    const body = Buffer.from('{"hello":"world"}');
    expect(verifySignature(body, sign(body.toString()), SECRET)).toBe(true);
  });

  it('rejects a signature computed with the wrong secret', () => {
    const body = Buffer.from('{"hello":"world"}');
    expect(verifySignature(body, sign(body.toString(), 'other-secret'), SECRET)).toBe(false);
  });

  it('rejects a signature computed over a different body', () => {
    const body = Buffer.from('{"hello":"world"}');
    expect(verifySignature(body, sign('{"hello":"tampered"}'), SECRET)).toBe(false);
  });

  it('rejects a missing signature header', () => {
    const body = Buffer.from('{"hello":"world"}');
    expect(verifySignature(body, undefined, SECRET)).toBe(false);
  });

  it('rejects a malformed signature header without throwing', () => {
    const body = Buffer.from('{"hello":"world"}');
    expect(verifySignature(body, 'not-a-real-signature', SECRET)).toBe(false);
  });
});

describe('scopeForEvent', () => {
  const tracked = ['acme/product'];
  const repository = { full_name: 'acme/product' };
  const slicePr = { number: 40, head: { ref: 'ronin/12/slice-2' } };
  const externalPr = { number: 41, head: { ref: 'feature/x' } };

  it('starts an assigned issue, scoped to that issue', () => {
    expect(scopeForEvent('issues', { action: 'assigned', issue: { number: 7 }, repository }, tracked, 'ronin-agent')).toEqual({
      repo: 'acme/product',
      scope: { flows: ['assign', 'issues'], resources: ['issue-7'] },
    });
  });

  it("moves a new commit's PR preview along with the PR's other flows", () => {
    expect(scopeForEvent('pull_request', { action: 'synchronize', pull_request: externalPr, repository }, tracked, 'ronin-agent')?.scope.flows).toEqual([
      'previews',
      'issues',
      'review',
      'exploration',
    ]);
  });

  it('scopes an event on a slice PR to the PR and its issue, whose job holds the whole stack', () => {
    expect(scopeForEvent('pull_request', { action: 'synchronize', pull_request: slicePr, repository }, tracked, 'ronin-agent')?.scope.resources).toEqual([
      'pr-40',
      'issue-12',
    ]);
  });

  it('scopes an event on a PR ronin does not manage to that PR alone', () => {
    expect(scopeForEvent('pull_request', { action: 'opened', pull_request: externalPr, repository }, tracked, 'ronin-agent')?.scope).toEqual({
      flows: ['issues', 'review', 'exploration', 'portal', 'auto-merge'],
      resources: ['pr-41'],
    });
  });

  it('hands a spec PR assignment or a PR marked ready to the assignment flow', () => {
    for (const action of ['assigned', 'ready_for_review']) {
      expect(scopeForEvent('pull_request', { action, pull_request: externalPr, repository }, tracked, 'ronin-agent')?.scope.flows).toEqual([
        'assign',
        'issues',
        'review',
      ]);
    }
  });

  it("follows a portal request's issue when it closes", () => {
    expect(scopeForEvent('issues', { action: 'closed', issue: { number: 40 }, repository }, tracked, 'ronin-agent')?.scope.flows).toEqual(['portal']);
  });

  it('cleans up after a closed or merged PR, starts a spec merged by hand, lets a PR stacked on it auto-merge, and follows a portal request', () => {
    expect(scopeForEvent('pull_request', { action: 'closed', pull_request: slicePr, repository }, tracked, 'ronin-agent')?.scope.flows).toEqual([
      'assign',
      'sweeps',
      'issues',
      'auto-merge',
      'portal',
    ]);
  });

  it('reads a comment on a PR as PR activity, leaving its issue to the handler', () => {
    expect(
      scopeForEvent(
        'issue_comment',
        { action: 'created', issue: { number: 40, pull_request: {} }, comment: { id: 1, body: '@ronin-agent revisá esto' }, repository },
        tracked,
        'ronin-agent',
      )?.scope,
    ).toEqual({
      flows: ['issues', 'idle-commands', 'review', 'exploration'],
      resources: ['pr-40'],
      // #370: the comment itself, so the run doesn't read it again.
      comments: [{ number: 40, comment: { id: 1, kind: 'issue', body: '@ronin-agent revisá esto', reactionsEyes: 0, authorLogin: '' } }],
    });
  });

  it('reads a comment on an issue only as a command on it', () => {
    expect(scopeForEvent('issue_comment', { action: 'created', issue: { number: 9 }, repository }, tracked, 'ronin-agent')?.scope).toEqual({
      flows: ['issue-commands'],
      resources: ['issue-9'],
    });
  });

  it('reads a new inline review comment and a submitted review as PR activity', () => {
    expect(scopeForEvent('pull_request_review_comment', { action: 'created', pull_request: slicePr, repository }, tracked, 'ronin-agent')?.scope.flows).toEqual(
      ['issues', 'idle-commands', 'review', 'exploration'],
    );
    expect(scopeForEvent('pull_request_review', { action: 'submitted', pull_request: slicePr, repository }, tracked, 'ronin-agent')?.scope.flows).toEqual([
      'auto-merge',
      'assign',
      'issues',
      'idle-commands',
      'review',
      'exploration',
    ]);
  });

  it('ignores a review being edited or dismissed, and an edited comment', () => {
    expect(scopeForEvent('pull_request_review', { action: 'edited', pull_request: slicePr, repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('pull_request_review', { action: 'dismissed', pull_request: slicePr, repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('issue_comment', { action: 'edited', issue: { number: 9 }, repository }, tracked, 'ronin-agent')).toBeNull();
  });

  it('writes the entry in Novedades for a published (non-prerelease) release only', () => {
    expect(scopeForEvent('release', { action: 'released', repository }, tracked, 'ronin-agent')?.scope).toEqual({ flows: ['updates'], resources: ['updates'] });
    expect(scopeForEvent('release', { action: 'published', repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('release', { action: 'created', repository }, tracked, 'ronin-agent')).toBeNull();
  });

  it('follows the deploys when a tag or a release workflow ends, not a PR CI run (#158)', () => {
    expect(scopeForEvent('workflow_run', { action: 'completed', repository, workflow_run: { event: 'push' } }, tracked, 'ronin-agent')?.scope).toEqual({
      flows: ['deploys'],
      resources: ['deploys'],
    });
    expect(scopeForEvent('workflow_run', { action: 'completed', repository, workflow_run: { event: 'release' } }, tracked, 'ronin-agent')?.scope).toEqual({
      flows: ['deploys'],
      resources: ['deploys'],
    });
    expect(scopeForEvent('workflow_run', { action: 'completed', repository, workflow_run: { event: 'pull_request' } }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('workflow_run', { action: 'requested', repository, workflow_run: { event: 'push' } }, tracked, 'ronin-agent')).toBeNull();
  });

  it('reacts when ronin:auto-merge goes on a PR, and only that label', () => {
    expect(
      scopeForEvent('pull_request', { action: 'labeled', label: { name: 'ronin:auto-merge' }, pull_request: slicePr, repository }, tracked, 'ronin-agent')
        ?.scope.flows,
    ).toEqual(['auto-merge']);
    expect(
      scopeForEvent('pull_request', { action: 'labeled', label: { name: 'ronin:attempts-2' }, pull_request: slicePr, repository }, tracked, 'ronin-agent'),
    ).toBeNull();
  });

  it('scopes CI finishing to every PR of the suite, and ignores a branch without one', () => {
    expect(
      scopeForEvent('check_suite', { action: 'completed', check_suite: { pull_requests: [slicePr, externalPr] }, repository }, tracked, 'ronin-agent')?.scope,
    ).toEqual({
      flows: ['auto-merge', 'issues', 'ci-quota'],
      resources: ['pr-40', 'issue-12', 'pr-41'],
    });
    expect(scopeForEvent('check_suite', { action: 'completed', check_suite: { pull_requests: [] }, repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('check_suite', { action: 'requested', check_suite: { pull_requests: [slicePr] }, repository }, tracked, 'ronin-agent')).toBeNull();
  });

  it('takes an issue up again when a person puts ronin:in-progress back, not when ronin does (#491)', () => {
    const labeled = (login: string, name = 'ronin:in-progress') =>
      scopeForEvent('issues', { action: 'labeled', label: { name }, sender: { login }, issue: { number: 7 }, repository }, tracked, 'ronin-agent');

    expect(labeled('ana-dev')?.scope).toMatchObject({ flows: ['issues'] });
    expect(labeled('Ronin-Agent')).toBeNull();
    expect(labeled('ana-dev', 'ronin:blocked')).toBeNull();
  });

  it('ignores a repo not in repos.json, a payload with no repository, the ping event and irrelevant events', () => {
    expect(
      scopeForEvent('issues', { action: 'assigned', issue: { number: 7 }, repository: { full_name: 'someone-else/other' } }, tracked, 'ronin-agent'),
    ).toBeNull();
    expect(scopeForEvent('issues', { action: 'assigned', issue: { number: 7 } }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('ping', { repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('push', { repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('issues', { action: 'labeled', issue: { number: 7 }, repository }, tracked, 'ronin-agent')).toBeNull();
  });

  it('goes straight to the command for a command on a PR, in a general or an inline comment', () => {
    for (const body of [
      '@ronin-agent /help',
      '@ronin-agent /preview un cliente con 40 catálogos',
      '@Ronin-Agent /auto-merge off',
      '@ronin-agent /fix-coments',
    ]) {
      expect(
        scopeForEvent(
          'issue_comment',
          { action: 'created', issue: { number: 40, pull_request: {} }, comment: { id: 1, body }, repository },
          tracked,
          'ronin-agent',
        )?.scope,
      ).toMatchObject({
        flows: ['pr-commands'],
        resources: ['pr-40'],
      });
    }
    expect(
      scopeForEvent(
        'pull_request_review_comment',
        { action: 'created', pull_request: slicePr, comment: { id: 1, body: '@ronin-agent /help' }, repository },
        tracked,
        'ronin-agent',
      )?.scope.flows,
    ).toEqual(['pr-commands']);
  });

  it('leaves /fix-comments to its flow: it needs the issue pipeline or the review', () => {
    expect(
      scopeForEvent(
        'issue_comment',
        { action: 'created', issue: { number: 40, pull_request: {} }, comment: { id: 1, body: '@ronin-agent /fix-comments' }, repository },
        tracked,
        'ronin-agent',
      )?.scope.flows,
    ).toEqual(['issues', 'idle-commands', 'review', 'exploration']);
  });

  // #370: Linear's bot links each issue with a comment, and each one was a
  // run of four flows that found nothing to do.
  it("ignores another app's comments unless they mention ronin, but not its reviews", () => {
    const bot = { login: 'linear[bot]', type: 'Bot' };
    expect(
      scopeForEvent(
        'issue_comment',
        { action: 'created', sender: bot, issue: { number: 40, pull_request: {} }, comment: { id: 1, body: 'Linked to ENG-12' }, repository },
        tracked,
        'ronin-agent',
      ),
    ).toBeNull();
    expect(
      scopeForEvent(
        'issue_comment',
        { action: 'created', sender: bot, issue: { number: 9 }, comment: { id: 2, body: 'Linked to ENG-12' }, repository },
        tracked,
        'ronin-agent',
      ),
    ).toBeNull();
    expect(
      scopeForEvent(
        'pull_request_review_comment',
        { action: 'created', sender: bot, pull_request: slicePr, comment: { id: 3, body: 'Sugerencia' }, repository },
        tracked,
        'ronin-agent',
      ),
    ).toBeNull();
    expect(
      scopeForEvent(
        'issue_comment',
        { action: 'created', sender: bot, issue: { number: 40, pull_request: {} }, comment: { id: 4, body: '@ronin-agent mirá esto' }, repository },
        tracked,
        'ronin-agent',
      ),
    ).not.toBeNull();
    expect(
      scopeForEvent(
        'pull_request_review',
        { action: 'submitted', sender: bot, pull_request: slicePr, review: { id: 5, body: 'Revisé' }, repository },
        tracked,
        'ronin-agent',
      ),
    ).not.toBeNull();
    // A person's comment without a mention still starts its run.
    expect(
      scopeForEvent(
        'issue_comment',
        {
          action: 'created',
          sender: { login: 'ana', type: 'User' },
          issue: { number: 40, pull_request: {} },
          comment: { id: 6, body: 'Lo miro mañana' },
          repository,
        },
        tracked,
        'ronin-agent',
      ),
    ).not.toBeNull();
  });

  it("ignores ronin's own comments and reviews", () => {
    const sender = { login: 'ronin-agent' };
    expect(
      scopeForEvent(
        'issue_comment',
        { action: 'created', issue: { number: 40, pull_request: {} }, comment: { id: 1, body: 'Estos son los comandos…' }, sender, repository },
        tracked,
        'ronin-agent',
      ),
    ).toBeNull();
    expect(scopeForEvent('pull_request_review_comment', { action: 'created', pull_request: slicePr, sender, repository }, tracked, 'ronin-agent')).toBeNull();
    expect(scopeForEvent('pull_request_review', { action: 'submitted', pull_request: externalPr, sender, repository }, tracked, 'ronin-agent')).toBeNull();
    // Its own PRs still count: one it just opened is part of an issue's stack.
    expect(scopeForEvent('pull_request', { action: 'opened', pull_request: slicePr, sender, repository }, tracked, 'ronin-agent')).not.toBeNull();
  });
});

describe('ackTarget', () => {
  it('acknowledges a new comment that mentions ronin, general or inline', () => {
    expect(
      ackTarget('issue_comment', { action: 'created', comment: { id: 5, body: '@ronin-agent /help' }, sender: { login: 'someone' } }, 'ronin-agent'),
    ).toEqual({ commentId: 5, kind: 'issue' });
    expect(
      ackTarget(
        'pull_request_review_comment',
        { action: 'created', comment: { id: 6, body: 'che @ronin-agent mirá esto' }, sender: { login: 'someone' } },
        'ronin-agent',
      ),
    ).toEqual({ commentId: 6, kind: 'review' });
  });

  it("leaves alone a comment without a mention, an edit, and ronin's own comments", () => {
    expect(ackTarget('issue_comment', { action: 'created', comment: { id: 5, body: 'lgtm' }, sender: { login: 'someone' } }, 'ronin-agent')).toBeNull();
    expect(
      ackTarget('issue_comment', { action: 'edited', comment: { id: 5, body: '@ronin-agent /help' }, sender: { login: 'someone' } }, 'ronin-agent'),
    ).toBeNull();
    expect(
      ackTarget('issue_comment', { action: 'created', comment: { id: 5, body: 'Usá @ronin-agent /help' }, sender: { login: 'ronin-agent' } }, 'ronin-agent'),
    ).toBeNull();
    expect(
      ackTarget('issue_comment', { action: 'created', comment: { id: 5, body: 'mail a x@ronin-agent.com' }, sender: { login: 'someone' } }, 'ronin-agent'),
    ).toBeNull();
  });
});

// #370: what an event about a comment brings of it.
describe('commentOf', () => {
  const sender = { login: 'ana' };
  it('takes a comment on a PR or an issue, an inline one with what it has of its thread, and a review with text', () => {
    expect(
      commentOf('issue_comment', {
        action: 'created',
        issue: { number: 9 },
        comment: { id: 3, body: '@ronin-agent /spike api', user: sender, created_at: '2026-10-23T03:00:00Z' },
      }),
    ).toEqual({
      number: 9,
      comment: { id: 3, kind: 'issue', body: '@ronin-agent /spike api', reactionsEyes: 0, authorLogin: 'ana', createdAt: '2026-10-23T03:00:00Z' },
    });
    expect(
      commentOf('pull_request_review_comment', {
        action: 'created',
        pull_request: { number: 40 },
        comment: { id: 5, body: '@ronin-agent ¿y esto?', user: sender, path: 'a.ts', line: 3, diff_hunk: '@@' },
      })?.comment,
    ).toMatchObject({
      kind: 'review',
      thread: { path: 'a.ts', line: 3, diffHunk: '@@', comments: [{ id: 5, authorLogin: 'ana', body: '@ronin-agent ¿y esto?' }] },
    });
    expect(
      commentOf('pull_request_review', {
        action: 'submitted',
        pull_request: { number: 40 },
        review: { id: 7, body: '@ronin-agent mirá', user: sender, submitted_at: '2026-10-23T03:00:00Z' },
      })?.comment,
    ).toMatchObject({ id: 7, kind: 'review-body' });
  });

  it('brings nothing for a review without text or for an event that is no comment', () => {
    expect(commentOf('pull_request_review', { action: 'submitted', pull_request: { number: 40 }, review: { id: 7, body: '' } })).toBeNull();
    expect(commentOf('check_suite', { action: 'completed', check_suite: { pull_requests: [{ number: 40 }] } })).toBeNull();
  });
});
