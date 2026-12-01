import { describe, expect, it } from 'vitest';
import { readSnapshot, type Graphql } from '../github-read.js';

// The import's GitHub read: one query per page with the four lists, and
// one more for the PRs a checklist points to that none of them had.

const node = (number: number, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  number,
  title: `#${number}`,
  url: `https://github.com/acme/tienda/issues/${number}`,
  body: '',
  state: 'OPEN',
  createdAt: updatedAt,
  updatedAt,
  closedAt: null,
  isDraft: false,
  headRefName: `rama-${number}`,
  headRefOid: null,
  labels: { nodes: [{ name: 'ronin' }] },
  assignees: { nodes: [] },
  comments: { nodes: [] },
  ...extra,
});
const page = (nodes: unknown[], next: string | null = null) => ({ nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } });

describe('readSnapshot', () => {
  it('reads a small repo in one call, leaving out what closed before the window', async () => {
    const queries: string[] = [];
    const graphql: Graphql = async <T>(query: string) => {
      queries.push(query);

      return {
        data: {
          repository: {
            openIssues: page([node(1, '2026-10-30T00:00:00Z')]),
            closedIssues: page([node(2, '2026-10-29T00:00:00Z', { state: 'CLOSED' }), node(3, '2026-09-01T00:00:00Z', { state: 'CLOSED' })], 'c1'),
            openPrs: page([node(4, '2026-10-30T00:00:00Z')]),
            closedPrs: page([]),
          },
        },
      } as T;
    };

    const { snapshot, calls } = await readSnapshot('acme/tienda', new Date('2026-10-01T00:00:00Z'), graphql);

    expect(calls).toBe(1);
    expect(snapshot.issues.map((i) => i.number)).toEqual([1, 2]);
    expect(snapshot.prs.map((p) => p.number)).toEqual([4]);
    expect(queries[0]).toContain('labels: ["ronin"]');
  });

  it('pages only the lists that have more, and fetches the PRs a checklist points to', async () => {
    const queries: string[] = [];
    const body = '## Slices\n\n- [x] Slice 1: Modelo — PR: #9\n';
    const graphql: Graphql = async <T>(query: string) => {
      queries.push(query);

      if (queries.length === 1) {
        return {
          data: {
            repository: {
              openIssues: page([node(1, '2026-10-30T00:00:00Z', { body })], 'next'),
              closedIssues: page([]),
              openPrs: page([]),
              closedPrs: page([]),
            },
          },
        } as T;
      }

      if (queries.length === 2) return { data: { repository: { openIssues: page([node(5, '2026-10-30T00:00:00Z')]) } } } as T;
      return { data: { repository: { pr9: node(9, '2025-01-01T00:00:00Z', { state: 'MERGED' }) } } } as T;
    };

    const { snapshot, calls } = await readSnapshot('acme/tienda', new Date('2026-10-01T00:00:00Z'), graphql);

    expect(calls).toBe(3);
    expect(queries[1]).toContain('after: "next"');
    expect(queries[1]).not.toContain('closedIssues');
    expect(queries[2]).toContain('pr9: issueOrPullRequest(number: 9)');
    expect(snapshot.issues.map((i) => i.number)).toEqual([1, 5]);
    expect(snapshot.prs.map((p) => [p.number, p.state])).toEqual([[9, 'MERGED']]);
  });
});
