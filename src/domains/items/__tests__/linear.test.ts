import { describe, expect, it } from 'vitest';
import type { LinearIssue } from '@platform/linear/linear-api.js';
import type { RepoGithub } from '../github.js';
import { cycleView, type RepoLinear } from '../linear.js';

const issue = (id: string, number: number | undefined, type: LinearIssue['state']['type'], extra: Partial<LinearIssue> = {}): LinearIssue => ({
  id,
  title: id,
  url: `https://linear.app/northwind/issue/${id}`,
  state: { name: type, type },
  ...(number !== undefined ? { githubNumber: number } : {}),
  ...extra,
});

const GH = {
  repo: 'acme/product',
  fetchedAt: '',
  previews: [],
  blocks: {},
  issues: [
    {
      number: 10,
      title: '',
      url: '',
      status: 'in-progress' as const,
      id: 'acme/product#10',
      key: 'acme/product#10',
      slices: [{ index: 0, title: 's', checked: false, prNumber: 50 }],
    },
    {
      number: 11,
      title: '',
      url: '',
      status: 'in-progress' as const,
      id: 'acme/product#11',
      key: 'acme/product#11',
      slices: [{ index: 0, title: 's', checked: false, prNumber: null }],
    },
    { number: 12, title: '', url: '', status: 'blocked' as const, id: 'acme/product#12', key: 'acme/product#12', slices: [] },
    { number: 13, title: '', url: '', status: 'other' as const, id: 'acme/product#13', key: 'acme/product#13', slices: [] },
  ],
  prs: [{ number: 50 }],
} as unknown as RepoGithub;

const LINEAR: RepoLinear = {
  repo: 'acme/product',
  workspace: 'northwind',
  fetchedAt: '',
  issues: {},
  cycle: {
    team: 'ENG',
    number: 17,
    startsAt: '2026-10-12',
    endsAt: '2026-10-19',
    scopeHistory: [3, 7],
    doneHistory: [1, 2],
    issues: [
      issue('ENG-1', 10, 'started'),
      issue('ENG-2', 11, 'started'),
      issue('ENG-3', 12, 'started'),
      issue('ENG-4', 13, 'started', { state: { name: 'In Review', type: 'started' }, assignee: 'dev-ejemplo' }),
      issue('ENG-5', undefined, 'started', { assignee: 'oskr' }),
      issue('ENG-6', 20, 'backlog', { project: { id: 'p', name: 'Catálogos' } }),
      issue('ENG-7', 10, 'completed'),
    ],
  },
};

describe('cycleView', () => {
  it("places ronin's issues by GitHub and the team's by their Linear state", () => {
    const view = cycleView(LINEAR, GH)!;
    expect(view.issues.map((i) => [i.id, i.bucket, i.owner])).toEqual([
      ['ENG-1', 'review', 'ronin'],
      ['ENG-2', 'ronin', 'ronin'],
      ['ENG-3', 'blocked', 'ronin'],
      ['ENG-4', 'review', 'dev-ejemplo'],
      ['ENG-5', 'started', 'oskr'],
      ['ENG-6', 'todo', ''],
      ['ENG-7', 'done', 'ronin'],
    ]);
    expect(view).toMatchObject({ repo: 'acme/product', workspace: 'northwind', team: 'ENG', number: 17, scopeHistory: [3, 7], doneHistory: [1, 2] });
    expect(view.issues[5]).toMatchObject({ number: 20, project: { name: 'Catálogos' } });
  });

  it('is null without a current cycle', () => {
    expect(cycleView({ ...LINEAR, cycle: null }, GH)).toBeNull();
  });
});
