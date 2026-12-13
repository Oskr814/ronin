import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GithubIssues } from '../issues.js';
import { GithubClient } from '../client.js';
import { API, BOT, recordedIssues, RecordedGithub, REPO, restIssue } from '../code/recorded.js';

// GithubIssues' lists (#970), against GitHub's recorded answers: the open
// issues by pages, as many as asked, the closed ones with the pull request
// that closed each, a work by its number, and who opened it.

const ISSUES = `/repos/${REPO}/issues`;

let gh: RecordedGithub;
let issues: GithubIssues;

beforeEach(() => {
  gh = new RecordedGithub();
  issues = recordedIssues();
  vi.stubGlobal('fetch', gh.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(gh.pending()).toEqual([]);
});

const pull = (number: number) => restIssue(number, { pull_request: { url: 'x' } });

describe('GithubIssues: las listas', () => {
  it('lee más de una página de abiertos hasta tener los que se piden, sin los pull requests', async () => {
    gh.on(`GET ${ISSUES}?state=open&sort=updated&direction=desc&per_page=3`, { body: [restIssue(9), pull(8), restIssue(7)] });
    gh.on(`GET ${ISSUES}?state=open&sort=updated&direction=desc&per_page=3&page=2`, { body: [pull(6), restIssue(5), restIssue(4)] });

    const open = await issues.openWorks({ first: 3 });

    expect(open.map((w) => w.key)).toEqual([`${REPO}#9`, `${REPO}#7`, `${REPO}#5`]);
  });

  it('para cuando una página trae menos de las que pidió', async () => {
    gh.on(`GET ${ISSUES}?state=open&sort=updated&direction=desc&per_page=100`, { body: [restIssue(2), pull(1)] });

    const open = await issues.openWorks({ first: 150 });

    expect(open.map((w) => w.key)).toEqual([`${REPO}#2`]);
  });

  it('da los cerrados con el pull request que cerró cada uno', async () => {
    gh.on(`GET ${ISSUES}?state=closed&sort=updated&direction=desc&per_page=3`, {
      body: [
        restIssue(12, { state: 'closed', state_reason: 'completed' }),
        restIssue(11, { state: 'closed', state_reason: 'not_planned' }),
        restIssue(10, { state: 'closed' }),
      ],
    });
    gh.on('graphql IssueClosers', {
      body: {
        repository: {
          i0: { timelineItems: { nodes: [{ closer: { __typename: 'PullRequest', number: 20, repository: { nameWithOwner: REPO } } }] } },
          i1: { timelineItems: { nodes: [{ closer: null }] }, closedByPullRequestsReferences: { nodes: [] } },
          i2: {
            timelineItems: { nodes: [{ closer: { __typename: 'Commit' } }] },
            closedByPullRequestsReferences: { nodes: [{ number: 18, state: 'MERGED', repository: { nameWithOwner: REPO } }] },
          },
        },
      },
    });

    const closed = await issues.closedWorks({ first: 3 });

    expect(closed.map((w) => [w.key, w.closedReason, w.closedBy])).toEqual([
      [`${REPO}#12`, 'completed', `${REPO}#20`],
      [`${REPO}#11`, 'not_planned', null],
      [`${REPO}#10`, 'completed', `${REPO}#18`],
    ]);
    expect(gh.one('graphql IssueClosers').variables).toEqual({ owner: 'northwind', name: 'shoppingcart', n0: 12, n1: 11, n2: 10 });
  });

  it('da los cerrados de un repositorio del que tiene solo el código (un workspace en Linear), y sin proyecto solo los suyos', async () => {
    // Arrange
    const code = new GithubIssues({
      connectionId: 'conn-github',
      client: new GithubClient({ token: 'token-de-la-app', baseUrl: API }),
      profile: 'app',
      identity: BOT,
      repos: [],
      writable: [REPO],
    });
    gh.on(`GET ${ISSUES}?state=closed&sort=updated&direction=desc&per_page=1`, { body: [restIssue(12, { state: 'closed', state_reason: 'completed' })] });
    gh.on('graphql IssueClosers', {
      body: { repository: { i0: { timelineItems: { nodes: [{ closer: null }] }, closedByPullRequestsReferences: { nodes: [] } } } },
    });

    // Act
    const closed = await code.closedWorks({ first: 1, project: { repo: REPO } });
    const own = await code.closedWorks({ first: 1 });

    // Assert
    expect(closed.map((w) => w.key)).toEqual([`${REPO}#12`]);
    expect(own).toEqual([]);
  });
});

describe('GithubIssues: un issue por su número', () => {
  it('lo lee con quién lo abrió y cuándo, y uno que es un pull request es not_found', async () => {
    gh.on(`GET ${ISSUES}/12`, { body: restIssue(12) });
    gh.on(`GET ${ISSUES}/13`, { body: pull(13) });

    const work = await issues.get(issues.workRef({ repo: REPO }, 12));
    const pr = issues.get(issues.workRef({ repo: REPO }, 13));

    expect(work).toMatchObject({ key: `${REPO}#12`, author: { id: '501', login: 'ana' }, createdAt: new Date('2026-11-30T10:00:00Z') });
    await expect(pr).rejects.toMatchObject({ code: 'not_found' });
  });
});
