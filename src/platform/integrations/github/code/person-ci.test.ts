import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Check } from '@platform/integrations/contract/code.js';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import type { GithubCode } from '../code.js';
import { GithubCiJobs } from './ci.js';
import { ANA, RecordedGithub, REPO, restPull } from './recorded.js';

// What's a person's own on a pull request (the pending review, the viewed
// files), ronin's reactions, Actions and Releases (#970), against GitHub's
// recorded answers.

const project = { repo: REPO };
const ref = { connectionId: 'conn-github', kind: 'change', id: `${REPO}#7` };
const PULLS = `/repos/${REPO}/pulls`;

let gh: RecordedGithub;
let code: GithubCode;

beforeEach(() => {
  gh = new RecordedGithub();
  code = gh.code();
  vi.stubGlobal('fetch', gh.fetch);
});

// Every recorded answer was asked for.
afterEach(() => {
  vi.unstubAllGlobals();
  expect(gh.pending()).toEqual([]);
});

const page = <T>(nodes: T[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });

function pending(reviews: unknown[], threads: unknown[] = []) {
  return {
    body: { repository: { pullRequest: { id: 'PR_kwDOAB7', headRefOid: 'a'.repeat(40), reviews: { nodes: reviews }, reviewThreads: page(threads) } } },
  };
}

const MINE = { id: 'PRR_91', databaseId: 91, viewerDidAuthor: true };

const thread = (id: string, comments: Array<[number, string]>) => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: 'src/cart.ts',
  subjectType: 'LINE',
  diffSide: 'RIGHT',
  line: 4,
  startLine: null,
  originalLine: 4,
  comments: page(
    comments.map(([n, state]) => ({
      id: `PRRC_${n}`,
      databaseId: n,
      author: { login: 'ana', databaseId: 501 },
      body: `comentario ${n}`,
      createdAt: '2026-12-01T11:00:00Z',
      url: `u${n}`,
      state,
      reactionGroups: [],
    })),
  ),
});

describe('GithubCode: la revisión pendiente de una persona', () => {
  it('no hay ninguna: null', async () => {
    gh.on('graphql PendingReview', pending([]));

    expect(await code.pendingReviews!.pendingReview(ref, ANA)).toBeNull();
    expect(gh.one('graphql PendingReview').token).toBe('token-de-ana');
  });

  it('da sus hilos con lo pendiente, nuevos o respuestas', async () => {
    gh.on(
      'graphql PendingReview',
      pending(
        [MINE],
        [
          thread('PRRT_1', [[11, 'PENDING']]),
          thread('PRRT_2', [
            [12, 'SUBMITTED'],
            [13, 'PENDING'],
          ]),
          thread('PRRT_3', [[14, 'SUBMITTED']]),
        ],
      ),
    );

    const review = await code.pendingReviews!.pendingReview(ref, ANA);

    expect(review?.ref.id).toBe('review:91');
    expect(review?.threads.map((t) => [t.ref.id, t.isNew, t.comments.map((c) => c.ref.id)])).toEqual([
      ['thread:PRRT_1', true, ['review-comment:11']],
      ['thread:PRRT_2', false, ['review-comment:13']],
    ]);
  });

  it('empieza la revisión con el primer comentario, en unas líneas', async () => {
    gh.on('graphql PendingReview', pending([]));
    gh.on('graphql AddPullRequestReview', { body: { addPullRequestReview: { pullRequestReview: { id: 'PRR_92' } } } });
    gh.on('graphql AddPullRequestReviewThread', {
      body: { addPullRequestReviewThread: { thread: { id: 'PRRT_5', comments: { nodes: [{ databaseId: 15, url: 'u15' }] } } } },
    });

    const added = await code.pendingReviews!.addPendingComment(ref, ANA, { path: 'src/cart.ts', lines: { side: 'head', line: 6, startLine: 4 } }, 'Ojo');

    expect(added.id).toBe('review-comment:15');
    expect(gh.one('graphql AddPullRequestReview').variables).toEqual({ pullRequestId: 'PR_kwDOAB7', commit: 'a'.repeat(40) });
    expect(gh.one('graphql AddPullRequestReviewThread').variables).toEqual({
      input: { pullRequestReviewId: 'PRR_92', path: 'src/cart.ts', body: 'Ojo', subjectType: 'LINE', line: 6, side: 'RIGHT', startLine: 4, startSide: 'RIGHT' },
    });
  });

  it('edita y borra un comentario pendiente por su id de nodo, y uno que no es suyo es not_found', async () => {
    const comment = { connectionId: 'conn-github', kind: 'comment', id: 'review-comment:11' };
    gh.on('graphql PendingReview', pending([MINE], [thread('PRRT_1', [[11, 'PENDING']])]));
    gh.on('graphql UpdatePullRequestReviewComment', { body: { updatePullRequestReviewComment: { pullRequestReviewComment: { id: 'PRRC_11' } } } });
    gh.on('graphql PendingReview', pending([MINE], [thread('PRRT_1', [[11, 'PENDING']])]));
    gh.on('graphql DeletePullRequestReviewComment', { body: { deletePullRequestReviewComment: { clientMutationId: null } } });
    gh.on('graphql PendingReview', pending([MINE]));

    await code.pendingReviews!.editPendingComment(ref, comment, ANA, 'Otro texto');
    await code.pendingReviews!.deletePendingComment(ref, comment, ANA);

    await expectIntegrationError(code.pendingReviews!.deletePendingComment(ref, comment, ANA), 'not_found');
    expect(gh.one('graphql UpdatePullRequestReviewComment').variables).toEqual({ id: 'PRRC_11', body: 'Otro texto' });
    expect(gh.one('graphql DeletePullRequestReviewComment').variables).toEqual({ id: 'PRRC_11' });
  });

  it('envía la revisión con su veredicto, y sin revisión es not_found', async () => {
    gh.on('graphql PendingReview', pending([MINE]));
    gh.on('graphql SubmitPullRequestReview', { body: { submitPullRequestReview: { pullRequestReview: { databaseId: 91, url: 'u91' } } } });
    gh.on('graphql PendingReview', pending([]));

    const sent = await code.pendingReviews!.submitPendingReview(ref, ANA, 'request_changes', 'Falta el test');

    expect(sent.id).toBe('review:91');
    expect(gh.one('graphql SubmitPullRequestReview').variables).toEqual({ id: 'PRR_91', event: 'REQUEST_CHANGES', body: 'Falta el test' });
    await expectIntegrationError(code.pendingReviews!.submitPendingReview(ref, ANA, 'comment', ''), 'not_found');
  });

  it('descarta la revisión, y sin revisión no manda nada', async () => {
    gh.on('graphql PendingReview', pending([MINE]));
    gh.on('graphql DeletePullRequestReview', { body: { deletePullRequestReview: { clientMutationId: null } } });
    gh.on('graphql PendingReview', pending([]));

    await code.pendingReviews!.discardPendingReview(ref, ANA);
    await code.pendingReviews!.discardPendingReview(ref, ANA);

    expect(gh.requests()).toEqual(['graphql PendingReview', 'graphql DeletePullRequestReview', 'graphql PendingReview']);
  });
});

describe('GithubCode: archivos vistos y reacciones', () => {
  it('da solo lo visto, y marca con el id del pull request', async () => {
    gh.on('graphql ViewedFiles', {
      body: {
        repository: {
          pullRequest: {
            files: page([
              { path: 'src/cart.ts', viewerViewedState: 'VIEWED' },
              { path: 'src/old.ts', viewerViewedState: 'DISMISSED' },
              { path: 'README.md', viewerViewedState: 'UNVIEWED' },
            ]),
          },
        },
      },
    });
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on('graphql MarkFileAsViewed', { body: { markFileAsViewed: { clientMutationId: null } } });

    const viewed = await code.viewed!.viewedFiles(ref, ANA);
    await code.viewed!.setFileViewed(ref, ANA, 'README.md', true);

    expect(viewed).toEqual(['src/cart.ts']);
    expect(gh.one('graphql MarkFileAsViewed')).toMatchObject({ token: 'token-de-ana', variables: { pullRequestId: 'PR_kwDOAB7', path: 'README.md' } });
  });

  it('reacciona en un comentario de la conversación o del diff, y no en una review', async () => {
    const conversation = { connectionId: 'conn-github', kind: 'comment', id: '31' };
    const onDiff = { connectionId: 'conn-github', kind: 'comment', id: 'review-comment:51' };
    gh.on(`POST /repos/${REPO}/issues/comments/31/reactions`, { status: 201, body: { content: 'eyes' } });
    gh.on(`GET /repos/${REPO}/pulls/comments/51/reactions?per_page=100`, {
      body: [{ content: 'eyes', created_at: '2026-12-01T13:00:00Z', user: { id: 9001, login: 'ronin[bot]' } }],
    });

    await code.reactions!.react(ref, conversation, 'eyes');
    const reactions = await code.reactions!.reactionsOf(ref, onDiff);

    expect(gh.one(`POST /repos/${REPO}/issues/comments/31/reactions`)).toMatchObject({ token: 'token-de-la-app', body: { content: 'eyes' } });
    expect(reactions).toEqual([{ content: 'eyes', by: { id: '9001', login: 'ronin[bot]' }, at: new Date('2026-12-01T13:00:00Z') }]);
    await expectIntegrationError(code.reactions!.react(ref, { connectionId: 'conn-github', kind: 'review', id: 'review:41' }, 'eyes'), 'unsupported');
  });
});

describe('GithubCode: Actions y releases', () => {
  const checks: Check[] = [
    { name: 'test', state: 'failure', url: `https://github.com/${REPO}/actions/runs/700/job/7001` },
    { name: 'lint', state: 'failure', url: `https://github.com/${REPO}/actions/runs/700/job/7002` },
    { name: 'ronin/review', state: 'failure' },
    { name: 'build', state: 'success', url: `https://github.com/${REPO}/actions/runs/700/job/7003` },
  ];
  const ci = () => new GithubCiJobs(code, async () => ({ checks }));

  it('da los checks fallidos con el log de su job, y el que no corrió por los minutos', async () => {
    gh.on(`GET /repos/${REPO}/actions/jobs/7001/logs`, { text: '2026-12-01T10:00:00Z Error: falta el caso vacío' });
    gh.on(`GET /repos/${REPO}/actions/jobs/7002/logs`, { status: 404, body: { message: 'Not Found' } });
    gh.on(`GET /repos/${REPO}/check-runs/7002/annotations`, {
      body: [{ annotation_level: 'failure', message: 'The job was not started because your account has reached its spending limit.' }],
    });

    const failed = await ci().failedChecks(ref, { skip: (name) => name.startsWith('ronin/') });

    expect(failed).toEqual([
      { name: 'test', url: checks[0]!.url, log: '2026-12-01T10:00:00Z Error: falta el caso vacío', outOfMinutes: false },
      { name: 'lint', url: checks[1]!.url, log: '', outOfMinutes: true },
    ]);
  });

  it('vuelve a correr solo las corridas fallidas del head, como la persona', async () => {
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on(`GET /repos/${REPO}/actions/runs?head_sha=${'a'.repeat(40)}&per_page=100`, {
      body: {
        total_count: 3,
        workflow_runs: [
          { id: 700, status: 'completed', conclusion: 'failure' },
          { id: 701, status: 'completed', conclusion: 'success' },
          { id: 702, status: 'in_progress', conclusion: null },
        ],
      },
    });
    gh.on(`POST /repos/${REPO}/actions/runs/700/rerun-failed-jobs`, { status: 201 });

    const rerun = await code.ci!.rerunFailedChecks(ref, ANA);

    expect(rerun).toBe(1);
    expect(gh.sent.every((s) => s.token === 'token-de-ana')).toBe(true);
  });

  it('da las corridas de un tag', async () => {
    gh.on(`GET /repos/${REPO}/actions/runs?branch=v1.2.0&per_page=20`, {
      body: {
        workflow_runs: [
          { id: 800, name: 'Desplegar', status: 'completed', conclusion: 'success', event: 'push', head_sha: 'c'.repeat(40), html_url: 'u800' },
          { id: 801, name: 'Avisar', status: 'queued', conclusion: null, event: 'push', head_sha: 'c'.repeat(40), html_url: 'u801' },
        ],
      },
    });

    const runs = await code.ci!.runsOf(project, 'v1.2.0');

    expect(runs).toEqual([
      { id: '800', name: 'Desplegar', state: 'success', event: 'push', headSha: 'c'.repeat(40), url: 'u800' },
      { id: '801', name: 'Avisar', state: 'pending', event: 'push', headSha: 'c'.repeat(40), url: 'u801' },
    ]);
  });

  it('publica un release de un tag que existe, una sola vez', async () => {
    const release = { tag: 'v2.0.0', title: 'v2.0.0', notes: 'Lo nuevo', prerelease: false };
    const url = `https://github.com/${REPO}/releases/tag/v2.0.0`;
    gh.on(`GET /repos/${REPO}/releases/tags/v2.0.0`, { status: 404, body: { message: 'Not Found' } });
    gh.on(`GET /repos/${REPO}/git/ref/tags/v2.0.0`, { body: { ref: 'refs/tags/v2.0.0', object: { sha: 'c'.repeat(40) } } });
    gh.on(`POST /repos/${REPO}/releases`, { status: 201, body: { html_url: url } });
    gh.on(`GET /repos/${REPO}/releases/tags/v2.0.0`, { body: { html_url: url } });

    const first = await code.releasePublishing!.publishRelease(project, release);
    const again = await code.releasePublishing!.publishRelease(project, release);

    expect([first, again]).toEqual([{ url }, { url }]);
    expect(gh.one(`POST /repos/${REPO}/releases`).body).toEqual({ tag_name: 'v2.0.0', name: 'v2.0.0', body: 'Lo nuevo', prerelease: false });
  });

  it('no publica el release de un tag que no existe', async () => {
    gh.on(`GET /repos/${REPO}/releases/tags/v9.9.9`, { status: 404, body: { message: 'Not Found' } });
    gh.on(`GET /repos/${REPO}/git/ref/tags/v9.9.9`, { status: 404, body: { message: 'Not Found' } });

    const publishing = code.releasePublishing!.publishRelease(project, { tag: 'v9.9.9', title: 'v9.9.9', notes: '', prerelease: false });

    await expectIntegrationError(publishing, 'invalid');
    expect(gh.requests()).not.toContain(`POST /repos/${REPO}/releases`);
  });
});
