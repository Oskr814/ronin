import { afterEach, describe, it, expect, vi } from 'vitest';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Deliberate, narrow exception to this repo's "github.ts has no test file"
// convention: isExternalReviewable is pure logic with no `gh` shelling, and
// it is the only guard keeping ronin from auto-reviewing its own PRs and
// other people's drafts — see final review Fix 6. Nothing else in github.ts
// is tested here, except lastMarkedReviewSha — pure too, and the only thing
// deciding which commit the incremental review diffs against, and threadOf —
// pure too, and what tells the agent which thread a mention lives in, and
// changesRequestedOn — pure too, and what keeps fix-review from looping on a
// review ronin already answered, and checksStatus — pure too, and what every
// CI decision on a slice PR reads, and reviewerDecisions — pure too, and
// who the dashboard says approved a PR, and reviewBodyComments — pure too,
// and which review texts get read for mentions, and rawReviewOf — pure too,
// and what those review texts are read from in a tick (#370), and
// specPrsToStart — pure too, and what starts a spec, legacySpecPrStates —
// against a fake gh, what a spec PR's labels said before the model (#970), discussionOf — pure
// too, and what the item's page reads of a PR, and listIssuesWithLabel
// — against a fake gh on the PATH, because a list bigger than the 1 MB
// default stopped every portal request of a busy repo.
vi.mock('../config/config.js', () => ({
  config: { githubLogin: 'ronin', githubApp: { login: '' } },
  LABEL_MANAGED: 'ronin',
  LABEL_STATES: { ready: 'ronin:ready', 'in-progress': 'ronin:in-progress', blocked: 'ronin:blocked', done: 'ronin:done' },
  LABEL_DIRECT_ISSUE: 'ronin:issue-fix',
}));

vi.mock('../agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' }),
}));

const {
  attemptCountFromLabels,
  isTransientGhError,
  isExternalReviewable,
  lastMarkedReviewSha,
  threadOf,
  changesRequestedOn,
  checksStatus,
  reviewerDecisions,
  reviewBodyComments,
  rawReviewOf,
  specPrsToStart,
  handMergedToStart,
  listIssuesWithLabel,
  legacySpecPrStates,
  specStateOfLabels,
  discussionOf,
} = await import('./github.js');
const { GithubApiError } = await import('./gh-api.js');
const { config } = (await import('../config/config.js')) as unknown as { config: { githubApp: { login: string } } };

describe('changesRequestedOn', () => {
  const review = (login: string, state: string, commitId: string) => ({ login, state, commitId });

  it('is true when the standing review asks for changes on the head', () => {
    expect(changesRequestedOn([review('ana', 'CHANGES_REQUESTED', 'head')], 'head')).toBe(true);
  });

  it('is false when the changes were requested on an older commit (northwind/shoppingcart#802)', () => {
    const reviews = [review('ana', 'CHANGES_REQUESTED', 'old'), review('ronin', 'COMMENTED', 'head')];
    expect(changesRequestedOn(reviews, 'head')).toBe(false);
  });

  it('ignores a later plain comment from the same reviewer, like GitHub does', () => {
    const reviews = [review('ana', 'CHANGES_REQUESTED', 'head'), review('ana', 'COMMENTED', 'head')];
    expect(changesRequestedOn(reviews, 'head')).toBe(true);
  });

  it('is false once that reviewer approves', () => {
    const reviews = [review('ana', 'CHANGES_REQUESTED', 'head'), review('ana', 'APPROVED', 'head')];
    expect(changesRequestedOn(reviews, 'head')).toBe(false);
  });
});

describe('isExternalReviewable', () => {
  it('excludes a draft PR', () => {
    expect(isExternalReviewable({ isDraft: true, author: { login: 'someone' } }, 'ronin')).toBe(false);
  });

  it('excludes a PR authored by the bot itself', () => {
    expect(isExternalReviewable({ isDraft: false, author: { login: 'ronin' } }, 'ronin')).toBe(false);
  });

  it('includes a non-draft PR authored by someone else', () => {
    expect(isExternalReviewable({ isDraft: false, author: { login: 'someone' } }, 'ronin')).toBe(true);
  });

  it('includes a PR with a null author (deleted/ghost account is not the bot)', () => {
    expect(isExternalReviewable({ isDraft: false, author: null }, 'ronin')).toBe(true);
  });

  it('still excludes a draft PR authored by the bot itself', () => {
    expect(isExternalReviewable({ isDraft: true, author: { login: 'ronin' } }, 'ronin')).toBe(false);
  });
});

describe('lastMarkedReviewSha', () => {
  const marker = (sha: string) => `<!-- ronin:review v=2 sha=${sha} mode=full criteria=abc -->\n## Review de ronin`;

  it('returns the SHA of the latest review carrying the marker', () => {
    const sha = lastMarkedReviewSha(
      [
        { login: 'ronin', body: marker('aaaaaaa1'), submittedAt: '2026-10-01T00:00:00Z' },
        { login: 'ronin', body: marker('bbbbbbb2'), submittedAt: '2026-10-03T00:00:00Z' },
        { login: 'ronin', body: marker('ccccccc3'), submittedAt: '2026-10-02T00:00:00Z' },
      ],
      'ronin',
    );
    expect(sha).toBe('bbbbbbb2');
  });

  it('ignores the bot reviews without the marker — replies to inline comments create those too', () => {
    const sha = lastMarkedReviewSha(
      [
        { login: 'ronin', body: marker('aaaaaaa1'), submittedAt: '2026-10-01T00:00:00Z' },
        { login: 'ronin', body: '', submittedAt: '2026-10-05T00:00:00Z' },
        { login: 'ronin', body: 'Revisión automática.', submittedAt: '2026-10-06T00:00:00Z' },
      ],
      'ronin',
    );
    expect(sha).toBe('aaaaaaa1');
  });

  it('ignores a marker written by anyone else', () => {
    expect(lastMarkedReviewSha([{ login: 'mallory', body: marker('ddddddd4'), submittedAt: '2026-10-09T00:00:00Z' }], 'ronin')).toBeUndefined();
  });

  it('is undefined when nothing matches', () => {
    expect(lastMarkedReviewSha([], 'ronin')).toBeUndefined();
  });
});

describe('threadOf', () => {
  const raw = (id: number, extra: Record<string, unknown> = {}) => ({ id, body: `c${id}`, reactions: { eyes: 0 }, user: { login: `u${id}` }, ...extra });
  const root = raw(10, { path: 'a.ts', line: 7, diff_hunk: '@@ hunk' });
  const reply = raw(20, { path: 'a.ts', line: null, in_reply_to_id: 10 });
  const other = raw(15, { path: 'b.ts', line: 3, diff_hunk: '@@ other' });
  const all = [reply, other, root];

  it("rebuilds a reply's thread from its root, oldest first, without other threads", () => {
    expect(threadOf(reply, all)).toEqual({
      path: 'a.ts',
      line: 7,
      diffHunk: '@@ hunk',
      comments: [
        { id: 10, authorLogin: 'u10', body: 'c10' },
        { id: 20, authorLogin: 'u20', body: 'c20' },
      ],
    });
  });

  it("gives a thread's first comment the same thread", () => {
    expect(threadOf(root, all)).toEqual(threadOf(reply, all));
  });

  it('falls back to the comment itself when its root is not in the list', () => {
    expect(threadOf(reply, [reply])).toMatchObject({ path: 'a.ts', line: null, comments: [{ id: 20 }] });
  });
});

describe('isTransientGhError', () => {
  it('recognizes GitHub or the network failing for a moment', () => {
    expect(
      isTransientGhError(
        new Error('Command failed: gh issue view 350 --json body --repo Contoso/contoso\nHTTP 500: 500 Internal Server Error (https://api.github.com/graphql)'),
      ),
    ).toBe(true);
    expect(isTransientGhError(new Error('Command failed: gh pr list\nHTTP 502: Bad Gateway'))).toBe(true);
    expect(isTransientGhError(new Error('Command failed: gh api repos/x\nPost "https://api.github.com/graphql": read tcp: connection reset by peer'))).toBe(
      true,
    );
  });

  it('leaves real errors and other commands out', () => {
    expect(isTransientGhError(new Error('Command failed: gh issue view 9\nGraphQL: Could not resolve to an issue'))).toBe(false);
    expect(isTransientGhError(new Error('Command failed: gh pr edit 3\nHTTP 422: Validation Failed'))).toBe(false);
    // Sent with fetch (#370): worded like gh, without its "Command failed".
    expect(isTransientGhError(new GithubApiError('gh api POST /graphql: Bad Gateway (HTTP 502)', 502))).toBe(true);
    expect(isTransientGhError(new GithubApiError('gh api GET /x: fetch failed (ECONNRESET)'))).toBe(true);
    expect(isTransientGhError(new GithubApiError('gh api GET /repos/x/issues/9: Not Found (HTTP 404)', 404))).toBe(false);
    expect(isTransientGhError(new Error('claude exited with code 1: HTTP 500'))).toBe(false);
  });

  // #508: the primary limit comes back with the hour; it costs no attempt.
  it("counts the rate limits as transient, the primary one and GraphQL's too", () => {
    expect(isTransientGhError(new GithubApiError('gh api GET /x: API rate limit exceeded for user ID 1. (HTTP 403)', 403))).toBe(true);
    expect(isTransientGhError(new GithubApiError('gh api graphql: GraphQL: API rate limit already exceeded for user ID 1. (RATE_LIMITED)'))).toBe(true);
    expect(isTransientGhError(new Error('Command failed: gh pr list\nGraphQL: API rate limit already exceeded for user ID 1.'))).toBe(true);
    expect(isTransientGhError(new GithubApiError('gh api GET /x: Resource not accessible by integration (HTTP 403)', 403))).toBe(false);
  });
});

describe('attemptCountFromLabels', () => {
  it('reads the counter, or 0 without one', () => {
    expect(attemptCountFromLabels(['ronin', 'ronin:attempts-5'])).toBe(5);
    expect(attemptCountFromLabels(['ronin'])).toBe(0);
  });
});

describe('checksStatus', () => {
  const run = (conclusion: string | null) => ({ __typename: 'CheckRun' as const, conclusion });
  const status = (context: string, state: string) => ({ __typename: 'StatusContext' as const, context, state });

  it('passes when every check run succeeded, neutral and skipped included', () => {
    expect(checksStatus([run('SUCCESS'), run('NEUTRAL'), run('SKIPPED')])).toEqual({ checksPassing: true, checksPending: false });
  });

  it('is pending while a check run has no conclusion yet, null or empty', () => {
    expect(checksStatus([run('SUCCESS'), run(null)])).toEqual({ checksPassing: false, checksPending: true });
    expect(checksStatus([run('')]).checksPending).toBe(true);
  });

  it('fails on a failed check run', () => {
    expect(checksStatus([run('SUCCESS'), run('FAILURE')])).toEqual({ checksPassing: false, checksPending: false });
  });

  it('reads a commit status by its state, not by a conclusion it never has', () => {
    expect(checksStatus([run('SUCCESS'), status('vercel', 'SUCCESS')])).toEqual({ checksPassing: true, checksPending: false });
    expect(checksStatus([status('vercel', 'PENDING')]).checksPending).toBe(true);
    expect(checksStatus([run('SUCCESS'), status('vercel', 'ERROR')])).toEqual({ checksPassing: false, checksPending: false });
  });

  it("ignores ronin's own statuses: a slice PR it reviewed is still green (Contoso/contoso#401)", () => {
    expect(checksStatus([run('SUCCESS'), run('SUCCESS'), status('ronin/review', 'SUCCESS')])).toEqual({ checksPassing: true, checksPending: false });
    expect(checksStatus([run('SUCCESS'), status('ronin/fix-comments', 'ERROR')])).toEqual({ checksPassing: true, checksPending: false });
  });

  it('is pending with no CI at all, even when ronin left a status', () => {
    expect(checksStatus([])).toEqual({ checksPassing: false, checksPending: true });
    expect(checksStatus([status('ronin/review', 'SUCCESS')])).toEqual({ checksPassing: false, checksPending: true });
  });

  it('passes with no checks in a repo that runs no CI: none will come', () => {
    expect(checksStatus([], false)).toEqual({ checksPassing: true, checksPending: false });
    expect(checksStatus([status('ronin/review', 'SUCCESS')], false)).toEqual({ checksPassing: true, checksPending: false });
    expect(checksStatus([run('FAILURE')], false)).toEqual({ checksPassing: false, checksPending: false });
  });
});

describe('reviewerDecisions', () => {
  const r = (author: string, state: string, submittedAt: string) => ({ author, state, submittedAt });
  it("keeps each reviewer's latest decision: a comment leaves it, a dismissal or a new decision replaces it", () => {
    expect(
      reviewerDecisions([
        r('ana', 'CHANGES_REQUESTED', '2026-10-18T10:00:00Z'),
        r('beto', 'APPROVED', '2026-10-18T09:00:00Z'),
        r('ana', 'APPROVED', '2026-10-18T11:00:00Z'),
        r('ana', 'COMMENTED', '2026-10-18T12:00:00Z'),
        r('caro', 'APPROVED', '2026-10-18T08:00:00Z'),
        r('caro', 'DISMISSED', '2026-10-18T13:00:00Z'),
      ]),
    ).toEqual([
      { author: 'beto', state: 'APPROVED' },
      { author: 'ana', state: 'APPROVED' },
    ]);
  });
});

describe('reviewBodyComments', () => {
  const review = (id: number, state: string, body: string | null, submittedAt?: string) => ({
    id,
    state,
    body,
    user: { login: 'ana' },
    submitted_at: submittedAt,
  });

  it('turns a submitted review with text into a review-body comment', () => {
    expect(reviewBodyComments([review(7, 'COMMENTED', '@ronin ya respondí', '2026-10-23T10:00:00Z')])).toEqual([
      { id: 7, kind: 'review-body', body: '@ronin ya respondí', reactionsEyes: 0, authorLogin: 'ana', createdAt: '2026-10-23T10:00:00Z' },
    ]);
  });

  it('leaves out a pending review and one sent with no text', () => {
    expect(
      reviewBodyComments([
        review(1, 'PENDING', '@ronin todavía no'),
        review(2, 'APPROVED', '', '2026-10-23T10:00:00Z'),
        review(3, 'COMMENTED', null, '2026-10-23T10:00:00Z'),
      ]),
    ).toEqual([]);
  });

  it('leaves out a review sent before review texts were read (#351)', () => {
    expect(reviewBodyComments([review(4, 'COMMENTED', '@ronin de antes', '2026-10-01T10:00:00Z')])).toEqual([]);
  });
});

describe('rawReviewOf (#370)', () => {
  it('reads a review from GraphQL as the REST /reviews brings it, by its REST id', () => {
    const review = rawReviewOf({
      databaseId: 7,
      state: 'COMMENTED',
      body: '@ronin ya respondí',
      submittedAt: '2026-10-23T10:00:00Z',
      author: { login: 'ana' },
    });
    expect(review).toEqual({ id: 7, state: 'COMMENTED', body: '@ronin ya respondí', user: { login: 'ana' }, submitted_at: '2026-10-23T10:00:00Z' });
    expect(reviewBodyComments([review!])).toEqual([
      { id: 7, kind: 'review-body', body: '@ronin ya respondí', reactionsEyes: 0, authorLogin: 'ana', createdAt: '2026-10-23T10:00:00Z' },
    ]);
  });

  it('keeps a pending review pending, with no submitted_at, and drops one without a REST id', () => {
    expect(rawReviewOf({ databaseId: 8, state: 'PENDING', body: '', submittedAt: null, author: { login: 'ronin' } })).toEqual({
      id: 8,
      state: 'PENDING',
      body: '',
      user: { login: 'ronin' },
    });
    expect(rawReviewOf({ databaseId: null, state: 'COMMENTED', body: 'x', submittedAt: null, author: null })).toBeNull();
  });
});

describe('handMergedToStart', () => {
  const pr = (state: string, headRefName: string) => ({ number: 7, state, headRefName });

  it("starts a spec ronin wrote that a person merged by hand (whether it started already is the model's)", () => {
    // Act
    const started = handMergedToStart(pr('MERGED', 'ronin/9/spec'));

    // Assert
    expect(started).toEqual({ number: 7, headRefName: 'ronin/9/spec', isDraft: false });
  });

  it("leaves an open or closed one, and a pull request that isn't a spec ronin wrote", () => {
    // Act
    const results = [pr('OPEN', 'ronin/9/spec'), pr('CLOSED', 'ronin/9/spec'), pr('MERGED', 'feat/x')].map(handMergedToStart);

    // Assert
    expect(results).toEqual([null, null, null]);
  });
});

describe('specPrsToStart', () => {
  const spec = (number: number, headRefName: string, over: { isDraft?: boolean; state?: string; reviews?: string[] } = {}) => ({
    number,
    headRefName,
    isDraft: over.isDraft ?? false,
    ...(over.state ? { state: over.state } : {}),
    latestReviews: (over.reviews ?? []).map((state) => ({ state })),
  });

  it("starts a spec ronin wrote when a person approves it, a draft too, and one a person wrote when it's ready", () => {
    expect(
      specPrsToStart([
        spec(10, 'ronin/9/spec', { reviews: ['APPROVED'] }),
        // A work of another tracker's (#501): its branch has its key.
        spec(16, 'ronin/eng-12/spec', { isDraft: true, reviews: ['APPROVED'] }),
        spec(11, 'ronin/8/spec', { isDraft: true, reviews: ['COMMENTED', 'APPROVED'] }),
        spec(12, 'ronin/7/spec'),
        spec(13, 'ronin/6/spec', { reviews: ['CHANGES_REQUESTED'] }),
        spec(14, 'specs/carrito'),
        spec(15, 'specs/pagos', { isDraft: true }),
      ]),
    ).toEqual([
      { number: 10, headRefName: 'ronin/9/spec', isDraft: false },
      { number: 16, headRefName: 'ronin/eng-12/spec', isDraft: true },
      { number: 11, headRefName: 'ronin/8/spec', isDraft: true },
      { number: 14, headRefName: 'specs/carrito', isDraft: false },
    ]);
  });

  it('starts a spec ronin wrote approved in ronin on its head (#658), not on an older one', () => {
    const approvals = { 20: { sha: 'h2', by: 'ana-dev', at: '' }, 21: { sha: 'h1', by: 'ana-dev', at: '' } };

    const started = specPrsToStart(
      [
        { ...spec(20, 'ronin/9/spec'), headRefOid: 'h2' },
        { ...spec(21, 'ronin/8/spec'), headRefOid: 'h2' },
      ],
      approvals,
    );

    expect(started).toEqual([{ number: 20, headRefName: 'ronin/9/spec', isDraft: false }]);
  });

  it('only an open one', () => {
    expect(specPrsToStart([spec(10, 'ronin/9/spec', { reviews: ['APPROVED'], state: 'MERGED' }), spec(14, 'specs/carrito', { state: 'CLOSED' })])).toEqual([]);
  });
});

describe('specStateOfLabels (#970)', () => {
  it('reads the state a spec PR had in its labels, before the model', () => {
    // Act
    const states = [['ronin:in-progress'], ['ronin', 'ronin:done'], ['ronin:blocked'], ['ronin']].map(specStateOfLabels);

    // Assert
    expect(states).toEqual(['in-progress', 'done', 'blocked', null]);
  });
});

// The spec PRs handed to ronin before the model (#970), read once: as a
// GitHub App (#610, its bot can't be assigned), by their author.
describe('legacySpecPrStates', () => {
  afterEach(() => {
    config.githubApp.login = '';
    vi.unstubAllEnvs();
  });

  async function fakeGh(listed: unknown[], viewed: unknown) {
    const dir = await mkdtemp(join(tmpdir(), 'fake-gh-'));
    await writeFile(
      join(dir, 'gh'),
      `#!/usr/bin/env node\nconst args = process.argv.slice(2);\nrequire('fs').appendFileSync(${JSON.stringify(join(dir, 'args'))}, args.join(' ') + '\\n');\nprocess.stdout.write(JSON.stringify(args[1] === 'list' ? ${JSON.stringify(listed)} : ${JSON.stringify(viewed)}));\n`,
    );
    await chmod(join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);

    return dir;
  }

  it('as a GitHub App, finds its spec PRs by their author, handed unless a label says how they went', async () => {
    // Arrange
    config.githubApp.login = 'ronin-tienda[bot]';
    const dir = await fakeGh(
      [
        { number: 5, headRefName: 'ronin/9/spec', labels: [] },
        { number: 6, headRefName: 'ronin/9/slice-1', labels: [] },
        { number: 7, headRefName: 'ronin/8/spec', labels: [{ name: 'ronin:blocked' }] },
      ],
      { labels: [{ name: 'ronin:done' }] },
    );

    // Act
    const states = await legacySpecPrStates([40]);
    const args = await readFile(join(dir, 'args'), 'utf8');
    await rm(dir, { recursive: true, force: true });

    // Assert
    expect(states).toEqual(
      new Map([
        [5, 'ready'],
        [7, 'blocked'],
        [40, 'done'],
      ]),
    );
    expect(args).toContain('--author app/ronin-tienda');
    expect(args).not.toContain('--assignee');
  });

  it("with an account, the ones assigned to it; another's without a state label isn't brought", async () => {
    // Arrange
    const dir = await fakeGh([{ number: 14, headRefName: 'specs/carrito', labels: [] }], { labels: [] });

    // Act
    const states = await legacySpecPrStates([40]);
    const args = await readFile(join(dir, 'args'), 'utf8');
    await rm(dir, { recursive: true, force: true });

    // Assert
    expect(states).toEqual(new Map([[14, 'ready']]));
    expect(args).toContain('--assignee ronin');
  });
});

describe('listIssuesWithLabel', () => {
  it('reads a list bigger than the 1 MB default of execFile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fake-gh-'));
    const body = 'x'.repeat(2 * 1024 * 1024);
    await writeFile(join(dir, 'gh'), `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify([{ number: 7, body: '${body}', state: 'OPEN' }]));\n`);
    await chmod(join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);

    const issues = await listIssuesWithLabel('ronin:portal').finally(() => rm(dir, { recursive: true, force: true }));

    vi.unstubAllEnvs();
    expect(issues).toEqual([{ number: 7, body, state: 'OPEN' }]);
  });
});

describe('discussionOf (#656)', () => {
  const raw = {
    number: 42,
    title: 'Teléfono',
    body: '',
    createdAt: '2026-11-18T10:00:00Z',
    url: 'https://github.com/acme/tienda/pull/42',
    state: 'OPEN',
    author: { login: 'ana-dev' },
    labels: { nodes: [] },
    comments: { nodes: [] },
  };

  it('keeps how many files a PR changes, all of them, apart from the first paths it lists', () => {
    const pr = discussionOf('pr', { ...raw, changedFiles: 140, files: { nodes: [{ path: 'a.ts' }] } });
    const issue = discussionOf('issue', { ...raw, changedFiles: 3 });

    expect([pr.changedFiles, pr.files]).toEqual([140, ['a.ts']]);
    expect(issue.changedFiles).toBeUndefined();
  });
});
