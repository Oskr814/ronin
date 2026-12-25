import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import type { GithubCode } from '../code.js';
import { ANA, pullNode, RecordedGithub, REPO, restPull } from './recorded.js';

// What GithubCode reads of a pull request and its conversation, and what it
// writes there (#970), against GitHub's recorded answers: the request it
// sends, and what it makes of the answer.

const project = { repo: REPO };
const ref = { connectionId: 'conn-github', kind: 'change', id: `${REPO}#7`, url: `https://github.com/${REPO}/pull/7` };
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

const page = <T>(nodes: T[], endCursor: string | null = null) => ({ nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });

describe('GithubCode: lo que trae un pull request', () => {
  it('lista por estado y base en GraphQL, y por prefijo y autor del lado de ronin', async () => {
    gh.on('graphql ChangesList', {
      body: {
        repository: {
          pullRequests: page([
            {
              ...pullNode(7, { state: 'MERGED', isCrossRepository: true }),
              closingIssuesReferences: page([{ number: 12, repository: { nameWithOwner: REPO } }]),
              mergeCommit: { oid: 'c'.repeat(40) },
            },
            { ...pullNode(8, { headRefName: 'feature/otra' }), closingIssuesReferences: page([]), mergeCommit: null },
            { ...pullNode(9, { author: { login: 'ana', databaseId: 501 } }), closingIssuesReferences: page([]), mergeCommit: null },
          ]),
        },
      },
    });

    const listed = await code.listChanges(project, { state: 'merged', base: 'main', branchPrefix: 'ronin/', author: { id: '9001' } });

    expect(gh.one('graphql ChangesList').variables).toMatchObject({ owner: 'northwind', name: 'shoppingcart', states: ['MERGED'], base: 'main', head: null });
    expect(listed).toEqual([
      expect.objectContaining({
        ref: expect.objectContaining({ id: `${REPO}#7` }),
        state: 'merged',
        fromFork: true,
        closes: [`${REPO}#12`],
        mergeCommitSha: 'c'.repeat(40),
      }),
    ]);
  });

  it('pide otra página hasta tener los que se piden', async () => {
    const node = (n: number) => ({ ...pullNode(n), closingIssuesReferences: page([]), mergeCommit: null });
    gh.on('graphql ChangesList', { body: { repository: { pullRequests: page([node(9)], 'c1') } } });
    gh.on('graphql ChangesList', { body: { repository: { pullRequests: page([node(8), node(7)], 'c2') } } });

    const listed = await code.listChanges(project, { state: 'all', first: 2 });

    expect(listed.map((c) => c.ref.id)).toEqual([`${REPO}#9`, `${REPO}#8`]);
    expect(gh.sent.map((s) => s.variables.after)).toEqual([null, 'c1']);
    expect(gh.sent[0]!.variables.states).toBeNull();
  });

  it('da los archivos con su diff, los shas de base y head, y quién lo abrió', async () => {
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on(`GET ${PULLS}/7/files?per_page=100`, {
      body: [
        { filename: 'src/cart.ts', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n-a\n+b\n+c\n d' },
        { filename: 'src/new-name.ts', previous_filename: 'src/old-name.ts', status: 'renamed', additions: 0, deletions: 0 },
      ],
    });

    const files = await code.changeFiles(ref);

    expect(files).toEqual({
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      author: { id: '9001', login: 'ronin[bot]' },
      truncated: false,
      files: [
        { path: 'src/cart.ts', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n-a\n+b\n+c\n d' },
        { path: 'src/new-name.ts', previousPath: 'src/old-name.ts', status: 'renamed', additions: 0, deletions: 0 },
      ],
    });
  });

  it('da los commits con su autor, y los archivos de uno', async () => {
    const sha = 'd'.repeat(40);
    gh.on(`GET ${PULLS}/7/commits?per_page=100`, {
      body: [
        {
          sha,
          author: { id: 501, login: 'ana' },
          commit: { message: 'Agrega el carrito\n\nCon el caso vacío', author: { name: 'Ana', date: '2026-12-01T09:00:00Z' } },
        },
        { sha: 'e'.repeat(40), author: null, commit: { message: 'Sin cuenta', author: { name: 'Alguien', date: '2026-12-01T09:30:00Z' } } },
      ],
    });
    gh.on(`GET /repos/${REPO}/commits/${sha}`, { body: { sha, files: [{ filename: 'src/cart.ts', status: 'added', additions: 3, deletions: 0 }] } });

    const commits = await code.changeCommits(ref);
    const files = await code.commitFiles(project, sha);

    expect(commits).toEqual([
      { sha, subject: 'Agrega el carrito', author: ANA, authorName: 'Ana', at: new Date('2026-12-01T09:00:00Z') },
      { sha: 'e'.repeat(40), subject: 'Sin cuenta', author: null, authorName: 'Alguien', at: new Date('2026-12-01T09:30:00Z') },
    ]);
    expect(files).toEqual([{ path: 'src/cart.ts', status: 'added', additions: 3, deletions: 0 }]);
  });

  it('lee un archivo en un commit, y uno que no está es not_found', async () => {
    const sha = 'a'.repeat(40);
    gh.on(`GET /repos/${REPO}/contents/src/cart%20nuevo.ts?ref=${sha}`, {
      body: { type: 'file', encoding: 'base64', content: Buffer.from('export const cart = [];\n').toString('base64') },
    });
    gh.on(`GET /repos/${REPO}/contents/src?ref=${sha}`, { body: [{ type: 'file', name: 'cart.ts' }] });
    gh.on(`GET /repos/${REPO}/contents/nada.ts?ref=${sha}`, { status: 404, body: { message: 'Not Found' } });

    const text = await code.fileAt(project, sha, 'src/cart nuevo.ts');

    expect(text).toBe('export const cart = [];\n');
    await expectIntegrationError(code.fileAt(project, sha, 'src'), 'not_found');
    await expectIntegrationError(code.fileAt(project, sha, 'nada.ts'), 'not_found');
  });

  it('una ruta que sale del repositorio no se pide a GitHub', async () => {
    for (const path of ['../../otro/contents/.env', 'src/../../x', './a.ts', 'src//a.ts', ''])
      await expectIntegrationError(code.fileAt(project, 'a'.repeat(40), path), 'not_found');
  });

  it('lee los archivos de un commit sin carpetas ni submódulos, y dice si GitHub los cortó', async () => {
    const sha = 'a'.repeat(40);
    gh.on(`GET /repos/${REPO}/git/trees/${sha}?recursive=1`, {
      body: {
        truncated: true,
        tree: [
          { path: 'src', type: 'tree' },
          { path: 'src/cart.ts', type: 'blob', size: 12 },
          { path: 'vendor/lib', type: 'commit' },
        ],
      },
    });

    const tree = await code.treeAt(project, sha);

    expect(tree).toEqual({ files: [{ path: 'src/cart.ts', size: 12 }], more: true });
  });
});

describe('GithubCode: la conversación de un pull request', () => {
  const comment = (id: number, body: string, state = 'SUBMITTED') => ({
    id: `PRRC_${id}`,
    databaseId: id,
    author: { login: 'ana', databaseId: 501 },
    body,
    createdAt: '2026-12-01T11:00:00Z',
    url: `https://github.com/${REPO}/pull/7#discussion_r${id}`,
    state,
    reactionGroups: [
      { content: 'EYES', reactors: { totalCount: 1 } },
      { content: 'HEART', reactors: { totalCount: 0 } },
    ],
  });

  it('junta comentarios, reviews enviadas e hilos, sin lo pendiente', async () => {
    gh.on(`GET /repos/${REPO}/issues/7/comments?per_page=100`, {
      body: [
        {
          id: 31,
          body: 'Listo para mirar',
          html_url: `https://github.com/${REPO}/pull/7#issuecomment-31`,
          created_at: '2026-12-01T10:00:00Z',
          user: { id: 9001, login: 'ronin[bot]' },
          reactions: { url: 'x', total_count: 2, '+1': 2, eyes: 0 },
        },
      ],
    });
    gh.on(`GET ${PULLS}/7/reviews?per_page=100`, {
      body: [
        {
          id: 41,
          body: 'Falta el caso vacío',
          state: 'CHANGES_REQUESTED',
          commit_id: 'a'.repeat(40),
          submitted_at: '2026-12-01T12:00:00Z',
          html_url: 'u41',
          user: { id: 501, login: 'ana' },
        },
        { id: 42, body: '', state: 'PENDING', commit_id: 'a'.repeat(40), html_url: 'u42', user: { id: 501, login: 'ana' } },
      ],
    });
    gh.on('graphql ChangeThreads', {
      body: {
        repository: {
          pullRequest: {
            reviewThreads: page([
              {
                id: 'PRRT_1',
                isResolved: true,
                isOutdated: true,
                path: 'src/cart.ts',
                subjectType: 'LINE',
                diffSide: 'RIGHT',
                line: null,
                startLine: null,
                originalLine: 3,
                comments: page([comment(51, '¿Y si está vacío?'), comment(52, 'Borrador', 'PENDING')]),
              },
              {
                id: 'PRRT_2',
                isResolved: false,
                isOutdated: false,
                path: 'README.md',
                subjectType: 'FILE',
                diffSide: 'RIGHT',
                line: null,
                startLine: null,
                originalLine: null,
                comments: page([comment(53, 'Solo pendiente', 'PENDING')]),
              },
            ]),
          },
        },
      },
    });

    const discussion = await code.discussion(ref);

    expect(discussion.comments).toEqual([
      expect.objectContaining({ ref: expect.objectContaining({ kind: 'comment', id: '31' }), body: 'Listo para mirar', reactions: { '+1': 2 } }),
    ]);
    expect(discussion.reviews).toEqual([
      expect.objectContaining({ ref: expect.objectContaining({ id: 'review:41' }), author: ANA, state: 'changes_requested', commitSha: 'a'.repeat(40) }),
    ]);
    expect(discussion.threads).toEqual([
      expect.objectContaining({
        ref: expect.objectContaining({ kind: 'thread', id: 'thread:PRRT_1' }),
        path: 'src/cart.ts',
        subject: 'line',
        side: 'head',
        line: null,
        originalLine: 3,
        resolved: true,
        outdated: true,
        comments: [expect.objectContaining({ ref: expect.objectContaining({ id: 'review-comment:51' }), body: '¿Y si está vacío?', reactions: { eyes: 1 } })],
      }),
    ]);
  });

  it('comenta como la persona en la conversación, en unas líneas y en un archivo', async () => {
    gh.on(`POST /repos/${REPO}/issues/7/comments`, { status: 201, body: { id: 61, html_url: 'u61' } });
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on(`POST ${PULLS}/7/comments`, { status: 201, body: { id: 62, html_url: 'u62' } });
    gh.on(`POST ${PULLS}/7/comments`, { status: 201, body: { id: 63, html_url: 'u63' } });

    const general = await code.commentAs(ref, ANA, 'Se ve bien');
    const onLines = await code.commentAs(ref, ANA, 'Esto se repite', { path: 'src/cart.ts', lines: { side: 'base', line: 9, startLine: 7 } });
    const onFile = await code.commentAs(ref, ANA, 'Sobra', { path: 'README.md', commitSha: 'f'.repeat(40) });

    expect([general.id, onLines.id, onFile.id]).toEqual(['61', 'review-comment:62', 'review-comment:63']);
    expect(gh.sent.every((s) => s.token === 'token-de-ana')).toBe(true);
    const [lines, file] = gh.sent.filter((s) => s.request === `POST ${PULLS}/7/comments`).map((s) => s.body);
    expect(lines).toEqual({ body: 'Esto se repite', commit_id: 'a'.repeat(40), path: 'src/cart.ts', line: 9, side: 'LEFT', start_line: 7, start_side: 'LEFT' });
    expect(file).toEqual({ body: 'Sobra', commit_id: 'f'.repeat(40), path: 'README.md', subject_type: 'file' });
  });

  it('responde y resuelve un hilo, como ronin o como la persona', async () => {
    const thread = { connectionId: 'conn-github', kind: 'thread', id: 'thread:PRRT_1' };
    gh.on('graphql AddPullRequestReviewThreadReply', { body: { addPullRequestReviewThreadReply: { comment: { databaseId: 71, url: 'u71' } } } });
    gh.on('graphql ResolveReviewThread', { body: { resolveReviewThread: { thread: { id: 'PRRT_1', isResolved: true } } } });
    gh.on('graphql UnresolveReviewThread', { body: { unresolveReviewThread: { thread: { id: 'PRRT_1', isResolved: false } } } });

    const reply = await code.reply(ref, thread, 'Hecho', null);
    await code.resolveThread(ref, thread, true, ANA);
    await code.resolveThread(ref, thread, false, null);

    expect(reply.id).toBe('review-comment:71');
    expect(gh.sent.map((s) => [s.request, s.token, s.variables])).toEqual([
      ['graphql AddPullRequestReviewThreadReply', 'token-de-la-app', { thread: 'PRRT_1', body: 'Hecho', review: null }],
      ['graphql ResolveReviewThread', 'token-de-ana', { id: 'PRRT_1' }],
      ['graphql UnresolveReviewThread', 'token-de-la-app', { id: 'PRRT_1' }],
    ]);
    await expectIntegrationError(code.reply(ref, { ...thread, kind: 'comment' }, 'x', null), 'not_found');
  });

  it('aprueba solo como una persona, con sus comentarios en líneas', async () => {
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on(`POST ${PULLS}/7/reviews`, { body: { id: 81, html_url: 'u81' } });
    const input = { verdict: 'approve' as const, body: 'Bien', comments: [{ path: 'src/cart.ts', lines: { side: 'head' as const, line: 4 }, body: 'Lindo' }] };

    await expectIntegrationError(code.review(ref, input, null), 'forbidden');
    const sent = await code.review(ref, input, ANA);

    expect(sent.id).toBe('review:81');
    expect(gh.one(`POST ${PULLS}/7/reviews`)).toMatchObject({
      token: 'token-de-ana',
      body: { commit_id: 'a'.repeat(40), event: 'APPROVE', body: 'Bien', comments: [{ path: 'src/cart.ts', body: 'Lindo', line: 4, side: 'RIGHT' }] },
    });
  });

  it('pide la review como la persona, y dice de quiénes se espera', async () => {
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on(`POST ${PULLS}/7/requested_reviewers`, { status: 201, body: { ...restPull(7), requested_reviewers: [{ login: 'beto-dev' }, { login: 'luis-qa' }] } });

    const waiting = await code.requestReview(ref, ['luis-qa'], ANA);

    expect(waiting).toEqual(['beto-dev', 'luis-qa']);
    expect(gh.one(`POST ${PULLS}/7/requested_reviewers`)).toMatchObject({ token: 'token-de-ana', body: { reviewers: ['luis-qa'] } });
  });

  it('cierra un pull request abierto, deja uno cerrado y no cierra uno mergeado', async () => {
    gh.on(`GET ${PULLS}/7`, { body: restPull(7) });
    gh.on(`PATCH ${PULLS}/7`, { body: restPull(7, { state: 'closed' }) });
    gh.on(`GET ${PULLS}/7`, { body: restPull(7, { state: 'closed' }) });
    gh.on(`GET ${PULLS}/7`, { body: restPull(7, { state: 'closed', merged: true }) });

    await code.closeChange(ref, ANA);
    await code.closeChange(ref, null);

    await expectIntegrationError(code.closeChange(ref, null), 'conflict');
    expect(gh.one(`PATCH ${PULLS}/7`)).toMatchObject({ token: 'token-de-ana', body: { state: 'closed' } });
  });

  it('pone un estado en el commit que se le dice, sin leer el pull request', async () => {
    const sha = '1'.repeat(40);
    gh.on(`POST /repos/${REPO}/statuses/${sha}`, { status: 201, body: {} });

    await code.setStatus(ref, { name: 'ronin/review', state: 'success', commitSha: sha });

    expect(gh.requests()).toEqual([`POST /repos/${REPO}/statuses/${sha}`]);
  });
});
