import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GithubCode } from '../code.js';
import { RecordedGithub, REPO } from './recorded.js';

// A repository's branches (#1040), the latest commit first, with their open
// pull request, against GitHub's recorded answers.

const project = { repo: REPO };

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

const branch = (name: string, at: string, pr?: { number: number; title: string }) => ({
  name,
  target: { committedDate: at },
  associatedPullRequests: { nodes: pr ? [pr] : [] },
});

describe('GithubCode.defaultBranch', () => {
  it("gives the repository's main branch, whatever its name", async () => {
    gh.on(`GET /repos/${REPO}`, { body: { full_name: REPO, default_branch: 'develop' } });

    const branch = await code.defaultBranch(project);

    expect(branch).toBe('develop');
  });
});

describe('GithubCode.listBranches', () => {
  it('gives each branch with when its last commit was made and its open pull request, page after page, the latest first', async () => {
    gh.on('graphql BranchesList', {
      body: {
        repository: {
          refs: {
            nodes: [branch('main', '2026-12-13T09:00:00Z'), branch('fix/old', '2026-11-01T09:00:00Z')],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
          },
        },
      },
    });
    gh.on('graphql BranchesList', {
      body: {
        repository: {
          refs: {
            nodes: [branch('ronin/app-123-total', '2026-12-14T10:00:00Z', { number: 212, title: 'Aplica el descuento' })],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    });

    const branches = await code.listBranches(project, { query: 'a', first: 2 });

    expect(branches).toEqual([
      { name: 'ronin/app-123-total', committedAt: new Date('2026-12-14T10:00:00Z'), change: { number: 212, title: 'Aplica el descuento' } },
      { name: 'main', committedAt: new Date('2026-12-13T09:00:00Z'), change: null },
    ]);
    expect(gh.requests()).toEqual(['graphql BranchesList', 'graphql BranchesList']);
  });

  it('reads a single page in a quick search, with the one named exactly that first', async () => {
    gh.on('graphql BranchesList', {
      body: {
        repository: {
          exact: branch('fix', '2026-01-01T09:00:00Z'),
          refs: { nodes: [branch('a/fix', '2026-12-13T09:00:00Z'), branch('b/fix', '2026-12-14T09:00:00Z')], pageInfo: { hasNextPage: true, endCursor: 'c1' } },
        },
      },
    });

    const branches = await code.listBranches(project, { query: 'fix', first: 2, quick: true });

    expect(branches.map((b) => b.name)).toEqual(['fix', 'b/fix']);
    expect(gh.requests()).toEqual(['graphql BranchesList']);
    expect(gh.one('graphql BranchesList').variables).toMatchObject({ query: 'fix', exact: 'refs/heads/fix', quick: true });
  });

  it('says the repository is not there', async () => {
    gh.on('graphql BranchesList', { body: { repository: null } });

    await expect(code.listBranches(project)).rejects.toMatchObject({ code: 'not_found' });
  });
});
