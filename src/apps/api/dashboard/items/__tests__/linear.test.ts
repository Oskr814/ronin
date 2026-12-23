import { describe, expect, it } from 'vitest';
import type { PlannedWork } from '@platform/integrations/contract/planned.js';
import type { RepoGithub } from '../types.js';
import { cycleView, type RepoLinear } from '../linear.js';

const issue = (id: string, type: PlannedWork['state']['type'], extra: Partial<PlannedWork> = {}): PlannedWork => ({
  id,
  title: id,
  url: `https://linear.app/northwind/issue/${id}`,
  state: { name: type, type },
  ...extra,
});

const GH = {
  repo: 'acme/product',
  fetchedAt: '',
  previews: [],
  blocks: {},
  issues: [
    {
      title: '',
      url: '',
      status: 'in-progress' as const,
      id: 'acme/ENG-1',
      key: 'ENG-1',
      slices: [{ index: 0, title: 's', checked: false, prNumber: 50 }],
    },
    {
      title: '',
      url: '',
      status: 'in-progress' as const,
      id: 'acme/ENG-2',
      key: 'ENG-2',
      slices: [{ index: 0, title: 's', checked: false, prNumber: null }],
    },
    { title: '', url: '', status: 'blocked' as const, id: 'acme/ENG-3', key: 'ENG-3', slices: [] },
    { title: '', url: '', status: 'other' as const, id: 'acme/ENG-4', key: 'ENG-4', slices: [] },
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
    works: [
      issue('ENG-1', 'started'),
      issue('ENG-2', 'started'),
      issue('ENG-3', 'started'),
      issue('ENG-4', 'started', { state: { name: 'In Review', type: 'started' }, assignee: 'dev-ejemplo' }),
      issue('ENG-5', 'started', { assignee: 'oskr' }),
      issue('ENG-6', 'backlog', { project: { id: 'p', name: 'Catálogos' } }),
      issue('ENG-7', 'completed'),
    ],
  },
};

describe('cycleView', () => {
  it("places ronin's issues by ronin and the team's by their state in the tracker", () => {
    const view = cycleView(LINEAR, GH)!;
    expect(view.issues.map((i) => [i.id, i.bucket, i.owner])).toEqual([
      ['ENG-1', 'review', 'ronin'],
      ['ENG-2', 'ronin', 'ronin'],
      ['ENG-3', 'blocked', 'ronin'],
      ['ENG-4', 'review', 'dev-ejemplo'],
      ['ENG-5', 'started', 'oskr'],
      ['ENG-6', 'todo', ''],
      ['ENG-7', 'done', ''],
    ]);
    expect(view).toMatchObject({ repo: 'acme/product', workspace: 'northwind', team: 'ENG', number: 17, scopeHistory: [3, 7], doneHistory: [1, 2] });
    expect(view.issues[5]).toMatchObject({ project: { name: 'Catálogos' } });
    expect(view.issues[0]).toMatchObject({ item: 'acme/ENG-1' });
  });

  it('is null without a current cycle', () => {
    expect(cycleView({ ...LINEAR, cycle: null }, GH)).toBeNull();
  });
});
