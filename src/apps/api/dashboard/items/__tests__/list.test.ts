import { describe, it, expect } from 'vitest';
import type { RunSummary } from '@platform/agents/runs.js';
import type { OpenPr, RepoGithub } from '../types.js';
import { buildItems, itemRunKeys, prNote } from '../list.js';

const REPO = 'acme/product';

function run(fields: Partial<RunSummary>): RunSummary {
  return {
    runId: 'r',
    repo: REPO,
    taskType: 'implement-slice',
    label: 'x',
    account: 'a',
    worktree: '/w',
    startedAt: '2026-10-16T10:00:00Z',
    state: 'ok',
    steps: 1,
    ...fields,
  };
}

function pr(fields: Partial<OpenPr>): OpenPr {
  return {
    number: 1,
    title: 'PR',
    url: 'u',
    author: 'ronin-agent',
    isDraft: false,
    headRefName: 'ronin/1/slice-1',
    baseRefName: 'main',
    reviewDecision: '',
    checks: [],
    ...fields,
  };
}

function github(fields: Partial<RepoGithub>): RepoGithub {
  return { repo: REPO, fetchedAt: '2026-10-16T10:00:00Z', issues: [], openIssues: [], prs: [], prIssue: {}, previews: [], blocks: {}, ...fields };
}

const ISSUE_879 = {
  number: 879,
  title: 'Validar stock y reservar',
  url: 'https://github.com/acme/product/issues/879',
  status: 'in-progress' as const,
  id: 'acme/product#879',
  key: 'acme/product#879',
  slices: [
    { index: 0, title: 'Reserva en el modelo', checked: true, prNumber: 881 },
    { index: 1, title: 'Validar al confirmar', checked: false, prNumber: 894 },
    { index: 2, title: 'Liberar vencidas', checked: false, prNumber: null },
  ],
};

describe('buildItems — issues only (#100)', () => {
  const OPEN = [
    { number: 405, title: 'Exportar a Excel', url: 'u405' },
    { number: 406, title: 'Otro', url: 'u406' },
  ];

  it("lists every open issue, but only ronin's and the ones it worked on without searching", () => {
    const items = buildItems(
      [REPO],
      [],
      [github({ issues: [ISSUE_879], openIssues: [{ number: 879, title: 'Validar stock y reservar', url: 'u' }, ...OPEN] })],
    );
    expect(items.map((i) => [i.id, i.listed, i.status])).toEqual([
      ['acme/product#879', true, 'waiting'],
      ['acme/product#406', false, 'open'],
      ['acme/product#405', false, 'open'],
    ]);
  });

  it("puts a person's PR inside its issue, and a run on it makes the issue listed", () => {
    const items = buildItems(
      [REPO],
      [run({ runId: 'rv', taskType: 'external-review', prNumber: 920, startedAt: '2026-10-16T12:00:00Z' })],
      [
        github({
          openIssues: OPEN,
          prs: [pr({ number: 920, author: 'valeria', headRefName: 'feat/405-excel', checks: [{ name: 'ci', outcome: 'failed' }] })],
          prIssue: { 920: 405 },
        }),
      ],
    );
    const issue = items.find((i) => i.id === 'acme/product#405')!;
    expect(issue).toMatchObject({
      listed: true,
      status: 'waiting',
      note: 'checks fallando en #920',
      pr: { number: 920, author: 'valeria' },
      prs: [920],
      runs: 1,
      lastRun: { runId: 'rv' },
    });
    expect(items.some((i) => i.id === 'acme/product#920')).toBe(false);
  });

  it('keeps the exploration PR pinned, a PR without an issue unlisted and an issue ronin worked on listed while GitHub could not be read', () => {
    const items = buildItems(
      [REPO],
      [run({ runId: 'a', taskType: 'external-review', prNumber: 722 }), run({ runId: 'b', taskType: 'spike', issueNumber: 300 })],
      [
        github({
          fetchedAt: '',
          error: 'GitHub no respondió',
          prs: [pr({ number: 911, headRefName: 'ronin/exploration/2026-10-16' }), pr({ number: 722, headRefName: 'feat/scanner', author: 'oskr' })],
        }),
      ],
    );
    expect(Object.fromEntries(items.map((i) => [i.id, [i.kind, i.listed, i.pinned ?? false]]))).toEqual({
      'acme/product#911': ['pr', true, true],
      'acme/product#722': ['pr', false, false],
      'acme/product#300': ['issue', true, false],
    });
  });

  it("keeps a closed issue's title, from GitHub's closed ones", () => {
    const runs = [run({ runId: 'a', taskType: 'fix-issue', issueNumber: 555 })];

    const items = buildItems([REPO], runs, [github({ closed: { 555: 'completed' }, closedTitles: { 555: 'Ordenar ubicaciones' } })]);

    expect(items.find((i) => i.id === 'acme/product#555')).toMatchObject({ title: 'Ordenar ubicaciones', github: 'completed' });
  });

  it("stops listing an issue ronin worked on once it's closed, also when how it closed couldn't be read", () => {
    const runs = [
      run({ runId: 'a', taskType: 'implement-slice', issueNumber: 300 }),
      run({ runId: 'b', taskType: 'spike', issueNumber: 301 }),
      run({ runId: 'c', taskType: 'spike', issueNumber: 302 }),
    ];

    const items = buildItems([REPO], runs, [github({ closed: { 300: 'completed', 301: 'not_planned' } })]);
    const unread = buildItems([REPO], runs, [github({ fetchedAt: '', error: 'GitHub no respondió' })]);

    expect(Object.fromEntries(items.map((i) => [i.id, [i.github, i.listed, i.title]]))).toEqual({
      'acme/product#300': ['completed', false, 'Issue #300'],
      'acme/product#301': ['not_planned', false, 'Issue #301'],
      // Not among the open ones, though its closed state is missing.
      'acme/product#302': [undefined, false, 'Issue #302'],
    });
    // GitHub not read yet: nothing to say it closed.
    expect(unread.map((i) => i.listed)).toEqual([true, true, true]);
  });

  it('says when the PR has conflicts', () => {
    expect(prNote(pr({ number: 9, mergeable: 'CONFLICTING' }))).toBe('conflictos en #9');
  });
});

describe('buildItems', () => {
  it("lists a work of another tracker by its workspace and key, with its slices' PRs and no issue number (#501, B5)", () => {
    const work = {
      id: 'tienda/ENG-12',
      key: 'ENG-12',
      title: 'El total del carrito',
      url: 'https://linear.app/northwind/issue/ENG-12',
      status: 'in-progress' as const,
      slices: [
        { index: 0, title: 'El modelo', checked: true, prNumber: 30 },
        { index: 1, title: 'La pantalla', checked: false, prNumber: 31 },
      ],
    };

    const items = buildItems([REPO], [], [github({ issues: [work], prs: [pr({ number: 31, headRefName: 'ronin/eng-12/slice-2' })] })]);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'tienda/ENG-12', key: 'ENG-12', kind: 'issue', url: work.url, status: 'waiting', listed: true, pr: { number: 31 } });
    expect(items[0].number).toBeUndefined();
    expect(items[0].slices?.map((s) => s.status)).toEqual(['merged', 'open']);
  });

  it('gives a work of another tracker the runs of its work, which have no issue number (#501, B6b)', () => {
    const work = {
      id: 'tienda/ENG-12',
      key: 'ENG-12',
      workId: '77',
      title: 'El total',
      url: 'https://linear.app/northwind/issue/ENG-12',
      status: 'in-progress' as const,
      slices: [],
    };
    const fix = run({ runId: 'r1', taskType: 'fix-issue', label: 'ENG-12', workId: '77', issueNumber: undefined, prNumber: undefined });

    const items = buildItems([REPO], [fix], [github({ issues: [work] })]);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'tienda/ENG-12', runs: 1, lastRun: { runId: 'r1' } });
    expect(itemRunKeys('tienda/ENG-12', github({ issues: [work] }))).toEqual(['tienda/ENG-12', 'work:77']);
  });

  it("gives a slice's issue in another tracker its PR's runs and commands: its preview's, a review's (#1002)", () => {
    const sliceIssue = { id: 'tienda/ENG-13', key: 'ENG-13', url: 'https://linear.app/northwind/issue/ENG-13', tracker: 'linear' };
    const slices = [
      { index: 0, title: 'Con su PR', prNumber: 41, checked: false, issue: sliceIssue },
      { index: 1, title: 'Sin PR', prNumber: null, checked: false, issue: { ...sliceIssue, id: 'tienda/ENG-14', key: 'ENG-14' } },
    ];
    const work = { id: 'tienda/ENG-12', key: 'ENG-12', workId: '77', title: 'El total', url: 'u', status: 'in-progress' as const, slices };
    const gh = github({ issues: [work] as never });

    const withPr = itemRunKeys('tienda/ENG-13', gh);
    const withoutPr = itemRunKeys('tienda/ENG-14', gh);

    expect(withPr).toEqual(['tienda/ENG-13', `${REPO}#41`]);
    expect(withoutPr).toEqual(['tienda/ENG-14']);
  });

  it("shows a work of another tracker with its spec's PR before it has slices (#772)", () => {
    const work = {
      id: 'tienda/ENG-12',
      key: 'ENG-12',
      workId: '77',
      title: 'El total',
      url: 'https://linear.app/northwind/issue/ENG-12',
      status: 'other' as const,
      slices: [],
      prs: [40],
    };
    const gh = github({ issues: [work], prs: [pr({ number: 40, isDraft: true, headRefName: 'ronin/eng-12/spec' })] });

    const items = buildItems([REPO], [], [gh]);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'tienda/ENG-12', pr: { number: 40 }, prs: [40] });
    expect(itemRunKeys('tienda/ENG-12', gh)).toEqual(['tienda/ENG-12', 'work:77', `${REPO}#40`]);
  });

  it("counts a run on a slice's PR alone as the issue's, not as an item of its own", () => {
    const items = buildItems(
      [REPO],
      [
        run({ runId: 'c', taskType: 'resolve-conflicts', prNumber: 894, state: 'running', startedAt: '2026-10-16T12:00:00Z' }),
        run({ runId: 'i', issueNumber: 879, sliceIndex: 1, startedAt: '2026-10-16T11:00:00Z' }),
      ],
      [github({ issues: [ISSUE_879], prs: [pr({ number: 894 })] })],
    );
    expect(items.map((item) => item.id)).toEqual(['acme/product#879']);
    expect(items[0]).toMatchObject({ status: 'running', runs: 2, lastRun: { runId: 'c' } });
  });

  it('keeps a fixed order, the newest first, whatever is running', () => {
    const items = buildItems(
      [REPO],
      [
        run({ runId: 'a', issueNumber: 870, state: 'running', startedAt: '2026-10-16T12:00:00Z' }),
        run({ runId: 'b', issueNumber: 879, startedAt: '2026-10-16T09:00:00Z', state: 'ok' }),
      ],
      [
        github({
          issues: [
            ISSUE_879,
            { ...ISSUE_879, number: 870, id: 'acme/product#870', key: 'acme/product#870', status: 'blocked' },
            { ...ISSUE_879, number: 875, id: 'acme/product#875', key: 'acme/product#875' },
          ],
        }),
      ],
    );
    expect(items.map((item) => item.number)).toEqual([879, 875, 870]);
  });

  it("shows an issue ronin manages with its slices and what it's waiting for, even with no recent runs", () => {
    const [item] = buildItems(
      [REPO],
      [],
      [
        github({
          issues: [ISSUE_879],
          prs: [
            pr({
              number: 894,
              checks: [
                { name: 'unit', outcome: 'passed' },
                { name: 'e2e', outcome: 'pending' },
              ],
            }),
          ],
        }),
      ],
    );
    expect(item).toMatchObject({
      id: 'acme/product#879',
      kind: 'issue',
      title: 'Validar stock y reservar',
      status: 'waiting',
      note: 'checks corriendo en #894',
      runs: 0,
    });
    expect(item.slices!.map((s) => [s.status, s.checks])).toEqual([
      ['merged', undefined],
      ['open', 'pending'],
      ['pending', undefined],
    ]);
    expect(item.pr?.number).toBe(894);
  });

  it('shows as GitHub says an issue and a slice that closed before the model noted it', () => {
    const [item] = buildItems([REPO], [], [github({ issues: [ISSUE_879], closed: { 879: 'completed', 894: 'merged' } })]);

    expect(item.github).toBe('completed');
    expect(item.slices!.map((s) => s.status)).toEqual(['merged', 'merged', 'pending']);
  });

  it("stands as the model says while GitHub's last read doesn't know the slice's pull request, as one just opened (#1169)", () => {
    // Arrange
    const slice = (index: number, change?: { state: 'open' | 'merged' | 'closed'; draft: boolean }) => ({
      index,
      title: `Parte ${index + 1}`,
      checked: false,
      prNumber: 950 + index,
      ...(change ? { change } : {}),
    });
    const slices = [slice(0, { state: 'open', draft: false }), slice(1, { state: 'open', draft: true }), slice(2, { state: 'closed', draft: false }), slice(3)];

    // Act
    const [unknown] = buildItems([REPO], [], [github({ issues: [{ ...ISSUE_879, slices }], prs: [] })]);
    const [known] = buildItems([REPO], [], [github({ issues: [{ ...ISSUE_879, slices }], prs: [], closed: { 950: 'closed', 951: 'merged' } })]);

    // Assert
    expect(unknown.slices!.map((s) => [s.status, s.draft])).toEqual([
      ['open', undefined],
      ['open', true],
      ['closed', undefined],
      ['closed', undefined],
    ]);
    expect(known.slices!.map((s) => s.status)).toEqual(['closed', 'merged', 'closed', 'closed']);
  });

  it("shows a ronin issue's PR before its slices list it, by the PR that closes it (#503)", () => {
    const gh = github({
      issues: [{ ...ISSUE_879, slices: [] }],
      prs: [pr({ number: 900, headRefName: 'ronin/879/slice-1' })],
      prIssue: { 900: 879 },
    });

    const [item] = buildItems([REPO], [], [gh]);

    expect(item.pr?.number).toBe(900);
    expect(item.note).toBe(prNote(gh.prs[0]));
  });

  it('keeps a slice done and not yet published as work going on, not one to start (#1220)', () => {
    // Arrange
    const slices = [
      { index: 0, title: 'Reserva en el modelo', checked: false, prNumber: null, staged: 'review' as const },
      { index: 1, title: 'Validar al confirmar', checked: false, prNumber: null },
    ];
    const single = [{ index: 0, title: 'Reserva en el modelo', checked: false, prNumber: null, staged: 'review' as const }];

    // Act
    const [item] = buildItems([REPO], [], [github({ issues: [{ ...ISSUE_879, slices }], prs: [] })]);
    const [alone] = buildItems([REPO], [], [github({ issues: [{ ...ISSUE_879, slices: single }], prs: [] })]);

    // Assert
    expect(item.note).toBe('en curso');
    expect(item.slices!.map((s) => s.staged ?? null)).toEqual(['review', null]);
    expect(alone.note).toBe('en curso');
  });

  it('marks it running while one of its runs is, and keeps its last run', () => {
    const [item] = buildItems([REPO], [run({ issueNumber: 879, state: 'running', runId: 'live' })], [github({ issues: [ISSUE_879] })]);
    expect(item).toMatchObject({ status: 'running', runs: 1, lastRun: { runId: 'live' } });
    expect(item.note).toBeUndefined();
  });

  it('shows a blocked issue with the reason ronin kept, and its preview', () => {
    const block = { reason: 'e2e falla 3 veces', url: 'https://github.com/acme/product/issues/879', at: '2026-10-16T09:00:00Z' };
    const [item] = buildItems(
      [REPO],
      [],
      [
        github({
          issues: [{ ...ISSUE_879, status: 'blocked' }],
          prs: [pr({ number: 894 })],
          previews: [{ prNumber: 894, appName: 'backoffice', url: 'https://media.ts.net:20001', sha: 'abc1234' }],
          blocks: { 879: block },
        }),
      ],
    );
    expect(item).toMatchObject({ status: 'blocked', block, preview: { prNumber: 894 } });
  });

  it('shows the reason of a blocked work of another tracker, kept by its key', () => {
    const block = { reason: 'CI nunca reportó resultados', url: 'https://linear.app/northwind/issue/ENG-12', at: '2026-10-16T09:00:00Z' };
    const work = { id: 'tienda/ENG-12', key: 'ENG-12', title: 'El total', url: block.url, status: 'blocked' as const, slices: [] };

    const [item] = buildItems([REPO], [], [github({ issues: [work], blocks: { 'ENG-12': block } })]);

    expect(item).toMatchObject({ id: 'tienda/ENG-12', status: 'blocked', block });
  });

  it("shows the model's block sentence when the repo's state kept none", () => {
    const block = { reason: 'Excepción no manejada procesando el issue', url: 'https://northwind.atlassian.net/browse/PYT-12', at: '2026-12-14T09:00:00Z' };
    const work = { id: 'tienda/PYT-12', key: 'PYT-12', title: 'El total', url: block.url, status: 'blocked' as const, block, slices: [] };

    const [item] = buildItems([REPO], [], [github({ issues: [work] })]);

    expect(item).toMatchObject({ status: 'blocked', block });
  });

  it('ignores a block reason once the issue is not blocked anymore', () => {
    const [item] = buildItems([REPO], [], [github({ issues: [ISSUE_879], blocks: { 879: { reason: 'viejo', url: 'u', at: 'x' } } })]);
    expect(item.block).toBeUndefined();
  });

  it("keeps recent runs about anything else, titled from GitHub when it's an open PR", () => {
    const items = buildItems(
      [REPO],
      [
        run({ taskType: 'external-review', prNumber: 412, runId: 'rev' }),
        run({ taskType: 'write-update', label: 'release v1.2.3', runId: 'chg', startedAt: '2026-10-16T09:00:00Z' }),
      ],
      [github({ prs: [pr({ number: 412, title: 'Agenda: turnos dobles', author: 'mfernandez', headRefName: 'agenda/dobles' })] })],
    );
    expect(items.map((i) => [i.id, i.kind, i.title])).toEqual([
      ['acme/product#412', 'pr', 'Agenda: turnos dobles'],
      ['acme/product:write-update:release v1.2.3', 'other', 'release v1.2.3'],
    ]);
  });

  it("still shows a repo's runs when its GitHub read failed", () => {
    const items = buildItems([REPO], [run({ issueNumber: 879, sliceTitle: 'Validar al confirmar' })], [undefined]);
    expect(items).toMatchObject([{ id: 'acme/product#879', title: 'Validar al confirmar', status: 'ok' }]);
  });

  it('lists the running first, then the blocked, then what waits', () => {
    const items = buildItems(
      [REPO],
      [run({ issueNumber: 3, state: 'running' })],
      [
        github({
          issues: [
            { ...ISSUE_879, number: 1, id: 'acme/product#1', key: 'acme/product#1', slices: [] },
            { ...ISSUE_879, number: 2, id: 'acme/product#2', key: 'acme/product#2', status: 'blocked', slices: [] },
            { ...ISSUE_879, number: 3, id: 'acme/product#3', key: 'acme/product#3', slices: [] },
          ],
        }),
      ],
    );
    expect(items.map((i) => [i.number, i.status])).toEqual([
      [3, 'running'],
      [2, 'blocked'],
      [1, 'waiting'],
    ]);
  });

  it('includes the open exploration PR', () => {
    const [item] = buildItems([REPO], [], [github({ prs: [pr({ number: 878, title: 'Exploración', headRefName: 'ronin/exploration/2026-W42' })] })]);
    expect(item).toMatchObject({ id: 'acme/product#878', kind: 'pr', status: 'waiting', note: 'pull request de exploración abierto' });
  });
});

describe("buildItems — GitHub's state (#129)", () => {
  it('says how each item stands on GitHub: open issues, open or draft PRs, and the ones that closed since ronin worked on them', () => {
    const items = buildItems(
      [REPO],
      [
        run({ runId: 'a', issueNumber: 870 }),
        run({ runId: 'b', issueNumber: 871 }),
        run({ runId: 'c', prNumber: 880 }),
        run({ runId: 'd', prNumber: 882 }),
        run({ runId: 'e', prNumber: 990 }),
        run({ runId: 'f', issueNumber: 12 }),
      ],
      [
        github({
          issues: [ISSUE_879],
          openIssues: [{ number: 879, title: 'Validar stock y reservar', url: 'u' }],
          prs: [pr({ number: 894, isDraft: true }), pr({ number: 990, headRefName: 'otra' })],
          closed: { 870: 'completed', 871: 'not_planned', 880: 'merged', 882: 'closed' },
        }),
      ],
    );
    const state = Object.fromEntries(items.map((i) => [i.number, i.github]));
    expect(state).toEqual({ 879: 'open', 870: 'completed', 871: 'not_planned', 880: 'merged', 882: 'closed', 990: 'open', 12: undefined });
    expect(items.find((i) => i.number === 879)?.slices?.map((s) => [s.status, s.draft])).toEqual([
      ['merged', undefined],
      ['open', true],
      ['pending', undefined],
    ]);
  });
});

describe('prNote', () => {
  it('says what an open PR waits for', () => {
    expect(prNote(pr({ checks: [{ name: 'e2e', outcome: 'failed' }] }))).toBe('checks fallando en #1');
    expect(prNote(pr({ reviewDecision: 'APPROVED', checks: [{ name: 'e2e', outcome: 'passed' }] }))).toBe('aprobado, falta el merge de #1');
    expect(prNote(pr({ reviewDecision: 'CHANGES_REQUESTED' }))).toBe('cambios pedidos en #1');
    expect(prNote(pr({}))).toBe('esperando review en #1');
  });
});

describe('itemRunKeys', () => {
  const gh = github({ issues: [ISSUE_879] });
  it("is an issue's own key plus its slices' PRs, and just the item's own for anything else", () => {
    expect(itemRunKeys('acme/product#879', gh)).toEqual(['acme/product#879', 'acme/product#881', 'acme/product#894']);
    expect(itemRunKeys('acme/product#894', gh)).toEqual(['acme/product#894']);
    expect(itemRunKeys('acme/product#879', undefined)).toEqual(['acme/product#879']);
    expect(itemRunKeys('acme/product:write-update:v1', gh)).toEqual(['acme/product:write-update:v1']);
  });
});

describe('buildItems — a spec under way (#772)', () => {
  it('lists the issue with where its spec stands, ronin answering or the draft waiting', () => {
    // Arrange
    const open = [
      { number: 405, title: 'Exportar a Excel', url: 'u405' },
      { number: 406, title: 'Otro', url: 'u406' },
    ];
    const specs = [
      { id: 'sp1', issue: '405', requestedBy: 'ana-dev', working: true, prNumber: null, prState: null, drafted: false },
      { id: 'sp2', issue: '406', requestedBy: 'ana-dev', working: false, prNumber: null, prState: null, drafted: true },
    ];

    // Act
    const items = buildItems([REPO], [], [github({ openIssues: open, specs })]);

    // Assert
    expect(items.sort((a, b) => (a.number ?? 0) - (b.number ?? 0)).map((i) => [i.number, i.status, i.note, i.spec, i.listed])).toEqual([
      [405, 'running', 'spec · ronin responde', { id: 'sp1', working: true }, true],
      [406, 'waiting', 'spec · borrador', { id: 'sp2', working: false }, true],
    ]);
  });
});
