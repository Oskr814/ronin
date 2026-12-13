import { describe, expect, it } from 'vitest';
import type { GithubClient } from './client.js';
import { repoChangeActivity, repoReleases, repoWorkActivity } from './activity.js';
import { repoOf } from './shared.js';

// What a repo's issues and pull requests went through, and its releases
// (#839), from GitHub's GraphQL: answered here by a client that pages over
// what the test gives it, the last updated first.

const REPO = repoOf('northwind/shoppingcart');
const NOW = Date.parse('2026-11-20T12:00:00Z');
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function client(lists: { open?: unknown[]; all?: unknown[]; releases?: unknown[] }, asked: string[] = []): GithubClient {
  return {
    graphql: async (query: string, vars: { after: string | null }) => {
      const field = query.includes('releases(') ? 'releases' : query.includes('pullRequests(') ? 'pullRequests' : 'issues';
      const list = field === 'releases' ? (lists.releases ?? []) : query.includes('states: [OPEN]') ? (lists.open ?? []) : (lists.all ?? []);
      asked.push(`${field}${query.includes('states: [OPEN]') ? ':open' : ''}@${vars.after ?? 0}`);
      const start = Number(vars.after ?? 0);
      const page = list.slice(start, start + 2);
      const more = start + 2 < list.length;

      return { repository: { [field]: { nodes: page, pageInfo: { hasNextPage: more, endCursor: more ? String(start + 2) : null } } } };
    },
  } as unknown as GithubClient;
}

const issue = (number: number, updatedAt: string, over: Record<string, unknown> = {}) => ({
  number,
  title: `issue ${number}`,
  url: `https://github.com/northwind/shoppingcart/issues/${number}`,
  createdAt: ago(40 * DAY),
  updatedAt,
  closedAt: null,
  stateReason: null,
  assignees: { nodes: [] },
  labels: { nodes: [] },
  timelineItems: { nodes: [] },
  ...over,
});

describe('the activity of a repo on GitHub', () => {
  it('reads back to the first read, adds what is open however old, and goes on from the last change', async () => {
    const asked: string[] = [];
    const gh = client(
      {
        all: [
          issue(3, ago(DAY), {
            closedAt: ago(DAY),
            stateReason: 'DUPLICATE',
            assignees: { nodes: [{ login: 'ana-dev', databaseId: 7 }] },
            labels: { nodes: [{ name: 'bug' }] },
            timelineItems: { nodes: [{ __typename: 'ReopenedEvent', createdAt: ago(5 * DAY) }] },
          }),
          issue(2, ago(2 * DAY)),
          issue(1, ago(300 * DAY)),
        ],
        open: [issue(9, ago(400 * DAY))],
      },
      asked,
    );

    const page = await repoWorkActivity(gh, REPO, null, { since: new Date(NOW - 180 * DAY) });

    expect(page.items.map((i) => i.key)).toEqual(['northwind/shoppingcart#3', 'northwind/shoppingcart#2', 'northwind/shoppingcart#9']);
    expect(page.items[0]).toMatchObject({
      closedReason: 'not_planned',
      assignees: [{ id: '7', login: 'ana-dev' }],
      labels: ['bug'],
      reopenedAt: [new Date(ago(5 * DAY))],
    });
    expect(page.hasMore).toBe(false);
    expect(asked).toEqual(['issues@0', 'issues@2', 'issues:open@0']);

    const next = await repoWorkActivity(client({ all: [issue(2, ago(DAY))] }), REPO, page.next, { since: new Date(0) });
    expect(next.items.map((i) => i.key)).toEqual(['northwind/shoppingcart#2']);
  });

  it('tells a pull request: when it left draft, who was asked and who reviewed, and what it closes', async () => {
    const gh = client({
      all: [
        {
          number: 12,
          title: 'El total',
          url: 'https://github.com/northwind/shoppingcart/pull/12',
          createdAt: ago(5 * DAY),
          updatedAt: ago(DAY),
          mergedAt: ago(DAY),
          closedAt: ago(DAY),
          isDraft: false,
          author: { login: 'ana-dev', databaseId: 7 },
          closingIssuesReferences: { nodes: [{ number: 3, repository: { nameWithOwner: 'northwind/shoppingcart' } }] },
          reviews: {
            nodes: [
              { author: { login: 'beto-dev', databaseId: 8 }, state: 'CHANGES_REQUESTED', submittedAt: ago(3 * DAY) },
              { author: { login: 'beto-dev', databaseId: 8 }, state: 'PENDING', submittedAt: null },
            ],
          },
          timelineItems: {
            nodes: [
              { __typename: 'ReadyForReviewEvent', createdAt: ago(4 * DAY) },
              { __typename: 'ReviewRequestedEvent', createdAt: ago(4 * DAY), requestedReviewer: { login: 'beto-dev', databaseId: 8 } },
              { __typename: 'ReviewRequestedEvent', createdAt: ago(4 * DAY), requestedReviewer: {} },
            ],
          },
        },
      ],
    });

    const page = await repoChangeActivity(gh, REPO, null, { since: new Date(NOW - 180 * DAY) });

    expect(page.items[0]).toMatchObject({
      key: 'northwind/shoppingcart#12',
      author: { id: '7', login: 'ana-dev' },
      readyAt: new Date(ago(4 * DAY)),
      requests: [{ reviewer: { id: '8', login: 'beto-dev' }, at: new Date(ago(4 * DAY)) }],
      reviews: [{ author: { id: '8', login: 'beto-dev' }, state: 'CHANGES_REQUESTED', at: new Date(ago(3 * DAY)) }],
      closes: ['northwind/shoppingcart#3'],
    });
  });

  it('keeps the published releases since the date, not the drafts, with their name and page', async () => {
    const gh = client({
      releases: [
        {
          tagName: 'v2',
          name: 'Versión 2',
          url: `https://github.com/${REPO.fullName}/releases/tag/v2`,
          createdAt: ago(DAY),
          publishedAt: ago(DAY),
          isPrerelease: false,
          isDraft: false,
        },
        { tagName: 'v2-rc', name: null, url: '', createdAt: ago(2 * DAY), publishedAt: null, isPrerelease: true, isDraft: true },
        { tagName: 'v1', name: '', url: '', createdAt: ago(200 * DAY), publishedAt: ago(200 * DAY), isPrerelease: false, isDraft: false },
      ],
    });

    const releases = await repoReleases(gh, REPO, new Date(NOW - 180 * DAY));

    expect(releases).toEqual([
      { tag: 'v2', name: 'Versión 2', url: `https://github.com/${REPO.fullName}/releases/tag/v2`, publishedAt: new Date(ago(DAY)), prerelease: false },
    ]);
  });

  it('with first, gives only the newest ones, named by their tag when they have no title', async () => {
    const gh = client({
      releases: [
        { tagName: 'v3', name: null, url: 'u3', createdAt: ago(DAY), publishedAt: ago(DAY), isPrerelease: false, isDraft: false },
        { tagName: 'v2', name: 'Dos', url: 'u2', createdAt: ago(2 * DAY), publishedAt: ago(2 * DAY), isPrerelease: false, isDraft: false },
        { tagName: 'v1', name: 'Uno', url: 'u1', createdAt: ago(3 * DAY), publishedAt: ago(3 * DAY), isPrerelease: false, isDraft: false },
      ],
    });

    const releases = await repoReleases(gh, REPO, new Date(0), 2);

    expect(releases.map((r) => [r.tag, r.name])).toEqual([
      ['v3', 'v3'],
      ['v2', 'Dos'],
    ]);
  });
});
