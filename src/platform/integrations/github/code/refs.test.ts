import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GithubCode } from '../code.js';
import { pullNode, RecordedGithub, REPO } from './recorded.js';

// What GithubCode says of a pull request besides its state (its number,
// when it opened, how many files), how it names a comment by its number
// and finds its thread, a status of ronin's that broke, and a reaction
// without the pull request (#970), against GitHub's recorded answers.

const project = { repo: REPO };
const ref = { connectionId: 'conn-github', kind: 'change', id: `${REPO}#7` };

let gh: RecordedGithub;
let code: GithubCode;

beforeEach(() => {
  gh = new RecordedGithub();
  code = gh.code();
  vi.stubGlobal('fetch', gh.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(gh.pending()).toEqual([]);
});

const page = <T>(nodes: T[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });

const thread = (id: string, comments: number[]) => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: 'src/cart.ts',
  subjectType: 'LINE',
  diffSide: 'RIGHT',
  line: 3,
  startLine: null,
  originalLine: 3,
  comments: page(
    comments.map((n) => ({
      id: `PRRC_${n}`,
      databaseId: n,
      author: { login: 'ana', databaseId: 501 },
      body: `Comentario ${n}`,
      createdAt: '2026-12-01T11:00:00Z',
      url: `https://github.com/${REPO}/pull/7#discussion_r${n}`,
      state: 'SUBMITTED',
      reactionGroups: [],
    })),
  ),
});

describe('GithubCode: el número, la fecha y los archivos de un pull request', () => {
  it('los lee con el resto del pull request', async () => {
    gh.on('graphql PullRequest', { body: { repository: { pullRequest: pullNode(7, { changedFiles: 4 }) } } });

    const change = await code.getChange(ref);

    expect(change).toMatchObject({ key: `${REPO}#7`, number: 7, createdAt: new Date('2026-11-30T10:00:00Z'), changedFiles: 4 });
  });
});

describe('GithubCode: un comentario por su número', () => {
  it('arma la ref de uno de la conversación y de uno del diff, y devuelve su número', () => {
    const inConversation = code.commentRef(project, 31);
    const onDiff = code.commentRef(project, 51, true);

    const numbers = [inConversation, onDiff, { ...ref, kind: 'review', id: 'review:41' }, { ...onDiff, connectionId: 'otra' }].map((c) =>
      code.commentNumber(c),
    );

    expect([inConversation.id, onDiff.id]).toEqual(['31', 'review-comment:51']);
    expect(numbers).toEqual([31, 51, null, null]);
  });

  it('encuentra el hilo de un comentario del diff leyendo solo los hilos, y ninguno para uno de la conversación', async () => {
    gh.on('graphql ChangeThreads', { body: { repository: { pullRequest: { reviewThreads: page([thread('PRRT_1', [50]), thread('PRRT_2', [51, 52])]) } } } });
    gh.on('graphql ChangeThreads', { body: { repository: { pullRequest: { reviewThreads: page([thread('PRRT_1', [50])]) } } } });

    const found = await code.threadOf(ref, code.commentRef(project, 52, true));
    const threads = await code.threads(ref);
    const none = await code.threadOf(ref, code.commentRef(project, 31));

    expect(found).toMatchObject({ ref: { kind: 'thread', id: 'thread:PRRT_2' }, comments: [{ body: 'Comentario 51' }, { body: 'Comentario 52' }] });
    expect(threads.map((t) => t.ref.id)).toEqual(['thread:PRRT_1']);
    expect(none).toBeNull();
    expect(gh.requests()).toEqual(['graphql ChangeThreads', 'graphql ChangeThreads']);
  });

  it('reacciona a un comentario con solo el repositorio', async () => {
    gh.on(`POST /repos/${REPO}/pulls/comments/51/reactions`, { status: 201, body: { content: 'eyes' } });

    await code.reactions!.react(project, code.commentRef(project, 51, true), 'eyes');

    expect(gh.one(`POST /repos/${REPO}/pulls/comments/51/reactions`)).toMatchObject({ token: 'token-de-la-app', body: { content: 'eyes' } });
  });
});

describe('GithubCode: un estado de ronin que falló', () => {
  it('lo pone como error, que GitHub muestra como un check fallido', async () => {
    const sha = '1'.repeat(40);
    gh.on(`POST /repos/${REPO}/statuses/${sha}`, { status: 201, body: {} });

    await code.setStatus(ref, { name: 'ronin/review', state: 'error', commitSha: sha, description: 'La review no terminó' });

    expect(gh.one(`POST /repos/${REPO}/statuses/${sha}`).body).toEqual({ state: 'error', context: 'ronin/review', description: 'La review no terminó' });
  });
});
