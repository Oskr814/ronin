import { describe, expect, it } from 'vitest';
import { mapRepo, originOf, optionsOf, workStateOf, type MappingContext } from '../mapping.js';
import type { GithubIssue, GithubPr, Snapshot } from '../types.js';

// From the labels to the model (#501, §8 step 1), with invented issues.

const REPO = 'acme/tienda';
const T0 = '2026-10-20T10:00:00Z';

function issue(number: number, over: Partial<GithubIssue> = {}): GithubIssue {
  return {
    number,
    title: `Issue ${number}`,
    url: `https://github.com/${REPO}/issues/${number}`,
    body: '',
    state: 'OPEN',
    createdAt: T0,
    updatedAt: T0,
    closedAt: null,
    labels: ['ronin'],
    assignees: ['ana'],
    comments: [],
    ...over,
  };
}

function pr(number: number, over: Partial<GithubPr> = {}): GithubPr {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    body: '',
    state: 'OPEN',
    isDraft: false,
    headRefName: `feature/${number}`,
    headRefOid: `sha${number}`,
    createdAt: T0,
    updatedAt: T0,
    labels: [],
    comments: [],
    ...over,
  };
}

function ctx(over: Partial<MappingContext> = {}): MappingContext {
  return { repo: REPO, roninLogin: 'ronin-bot', blocks: {}, requestOfIssue: new Map(), requestNumbers: new Set(), ...over };
}

const map = (issues: GithubIssue[], prs: GithubPr[] = [], c: MappingContext = ctx()) => mapRepo({ repo: REPO, issues, prs } satisfies Snapshot, c);

const checklist = (...lines: string[]) => `Descripción\n\n## Slices\n\n${lines.join('\n')}\n`;

describe('the origin and the options of a work', () => {
  it('reads where it came from in its labels, a spec having none of its own', () => {
    const cases = [
      [['ronin', 'ronin:portal', 'ronin:issue-fix'], 'request'],
      [['ronin', 'ronin:propuesta', 'ronin:issue-fix'], 'exploration'],
      [['ronin', 'ronin:issue-fix'], 'assigned'],
      [['ronin', 'ronin:in-progress'], 'spec'],
    ] as const;

    const origins = cases.map(([labels]) => originOf([...labels]));

    expect(origins).toEqual(cases.map(([, origin]) => origin));
  });

  it('keeps whether an exploration issue was a finding or an idea, and stacked PRs', () => {
    const finding = optionsOf(['ronin', 'ronin:propuesta'], 'exploration');
    const idea = optionsOf(['ronin', 'ronin:propuesta', 'ronin:idea', 'ronin:stack-prs'], 'exploration');
    const plain = optionsOf(['ronin', 'ronin:issue-fix'], 'assigned');

    expect(finding).toEqual({ exploration: 'finding' });
    expect(idea).toEqual({ exploration: 'idea', stackPrs: true });
    expect(plain).toEqual({});
  });
});

describe('the state of a work', () => {
  it('maps each state label, and a closed issue to done or discarded', () => {
    const states = [
      workStateOf({ state: 'OPEN', labels: ['ronin'] }, [], new Map()),
      workStateOf({ state: 'OPEN', labels: ['ronin', 'ronin:ready'] }, [], new Map()),
      workStateOf({ state: 'OPEN', labels: ['ronin', 'ronin:in-progress'] }, [], new Map()),
      workStateOf({ state: 'OPEN', labels: ['ronin', 'ronin:done'] }, [], new Map()),
      workStateOf({ state: 'CLOSED', labels: ['ronin', 'ronin:done'] }, [], new Map()),
      workStateOf({ state: 'CLOSED', labels: ['ronin', 'ronin:in-progress'] }, [], new Map()),
    ];

    expect(states).toEqual(['new', 'ready', 'in_progress', 'done', 'done', 'discarded']);
  });

  it('is in review when every slice left has its PR open and out of draft', () => {
    const body = checklist('- [x] Slice 1: Modelo — PR: #20', '- [ ] Slice 2: Pantalla — PR: #21');

    const ready = map([issue(10, { labels: ['ronin', 'ronin:in-progress'], body })], [pr(20, { state: 'MERGED' }), pr(21)]);
    const draft = map([issue(10, { labels: ['ronin', 'ronin:in-progress'], body })], [pr(20, { state: 'MERGED' }), pr(21, { isDraft: true })]);

    expect(ready.works[0].state).toBe('in_review');
    expect(draft.works[0].state).toBe('in_progress');
  });

  it('keeps whether each change is a draft', () => {
    const body = checklist('- [ ] Slice 1: Pantalla — PR: #21');

    const { changes } = map([issue(10, { labels: ['ronin', 'ronin:in-progress'], body })], [pr(21, { isDraft: true })]);

    expect(changes.map((c) => [c.number, c.draft])).toEqual([[21, true]]);
  });

  it("keeps each change's attempts from its PR's label", () => {
    const body = checklist('- [ ] Slice 1: Pantalla — PR: #21\n- [ ] Slice 2: Recibo — PR: #22');

    const { changes } = map([issue(10, { labels: ['ronin', 'ronin:in-progress'], body })], [pr(21, { labels: ['ronin:attempts-2'] }), pr(22)]);

    expect(changes.map((c) => [c.number, c.attempts])).toEqual([
      [21, 2],
      [22, 0],
    ]);
  });

  it("turns ronin:blocked into an open block with repo_state's reason, keeping the state its slices say", () => {
    const body = checklist('- [ ] Slice 1: Arreglo — PR: _pendiente_');
    const blocks = { 10: { reason: 'El agente pidió más información', url: 'https://example.invalid/10', at: '2026-10-21T08:00:00.000Z' } };

    const { works } = map([issue(10, { labels: ['ronin', 'ronin:issue-fix', 'ronin:blocked'], body })], [], ctx({ blocks }));

    expect(works[0].state).toBe('in_progress');
    expect(works[0].blocks).toEqual([
      { reason: 'labeled', detail: 'El agente pidió más información', unblock: { source: 'repo_state', at: '2026-10-21T08:00:00.000Z' } },
    ]);
    expect(works[0].touchedAt).toBe('2026-10-21T08:00:00.000Z');
  });
});

describe('the tasks and changes of a work', () => {
  it('makes a task of each slice, in order, with its PR as a change of the work', () => {
    const body = checklist('- [x] Slice 1: Modelo — PR: #20', '- [ ] Slice 2: Pantalla — PR: #21', '- [ ] Slice 3: Correo — PR: _pendiente_');
    const prs = [pr(20, { state: 'MERGED', headRefName: 'ronin/10/slice-1' }), pr(21, { headRefName: 'ronin/10/slice-2', labels: ['ronin:auto-merge'] })];

    const { works, changes } = map([issue(10, { labels: ['ronin', 'ronin:in-progress'], body })], prs);

    expect(works[0].tasks).toEqual([
      { position: 1, title: 'Modelo', state: 'merged', prNumber: 20 },
      { position: 2, title: 'Pantalla', state: 'in_review', prNumber: 21 },
      { position: 3, title: 'Correo', state: 'pending', prNumber: null },
    ]);
    expect(changes.map((c) => [c.number, c.state, c.workNumber, c.autoMerge])).toEqual([
      [20, 'merged', 10, false],
      [21, 'open', 10, true],
    ]);
  });

  it("finds by its branch the PR of a slice the checklist hasn't recorded yet", () => {
    const body = checklist('- [ ] Slice 1: Arreglo — PR: _pendiente_');

    const { works, changes } = map([issue(10, { labels: ['ronin', 'ronin:in-progress'], body })], [pr(30, { headRefName: 'ronin/10/slice-1' })]);

    expect(works[0].tasks[0]).toEqual({ position: 1, title: 'Arreglo', state: 'in_review', prNumber: 30 });
    expect(changes.map((c) => c.number)).toEqual([30]);
  });

  it("points a spec PR's change to its work, by its branch or by ronin's comment", () => {
    const issues = [issue(10, { labels: ['ronin', 'ronin:in-progress'] }), issue(11, { labels: ['ronin', 'ronin:in-progress'] })];
    const prs = [
      pr(40, { state: 'MERGED', headRefName: 'ronin/10/spec', labels: ['ronin:done'] }),
      pr(41, {
        state: 'MERGED',
        headRefName: 'spec/correo',
        labels: ['ronin:done'],
        comments: [{ author: 'ronin-bot', body: `🚀 Started: tracked in https://github.com/${REPO}/issues/11` }],
      }),
    ];

    const { changes, anomalies } = map(issues, prs);

    expect(changes.map((c) => [c.number, c.workNumber])).toEqual([
      [40, 10],
      [41, 11],
    ]);
    expect(anomalies).toEqual([]);
  });

  it("notes a slice whose PR couldn't be read", () => {
    const body = checklist('- [x] Slice 1: Modelo — PR: #99');

    const { works, anomalies } = map([issue(10, { labels: ['ronin', 'ronin:done'], body })]);

    expect(works[0].tasks).toEqual([{ position: 1, title: 'Modelo', state: 'merged', prNumber: 99 }]);
    expect(anomalies.map((a) => [a.what, a.number])).toEqual([['pr.not_found', 10]]);
  });
});

describe('the responsible and the people', () => {
  it("takes the first assignee who isn't ronin", () => {
    const { works, people } = map([issue(10, { assignees: ['ronin-bot', 'Beto', 'ana'] })]);

    expect(works[0].responsible).toBe('beto');
    expect(works[0].blocks).toEqual([]);
    expect(people).toEqual(['ana', 'beto']);
  });

  it('blocks an open work assigned only to ronin as missing its responsible, but not a closed one', () => {
    const { works } = map([issue(10, { assignees: ['ronin-bot'] }), issue(11, { assignees: [], state: 'CLOSED', closedAt: T0 })]);

    expect(works[0].responsible).toBeNull();
    expect(works[0].blocks).toEqual([{ reason: 'missing_responsible', detail: null, unblock: {} }]);
    expect(works[1].blocks).toEqual([]);
  });

  it('in personal mode, the dev is a person and the responsible of a work nobody else has (#503)', () => {
    const personal = { ...ctx(), roninLogin: '', defaultResponsible: 'Ana' };

    const { works, people } = map([issue(10, { assignees: ['ana'] }), issue(11, { assignees: [] }), issue(12, { assignees: ['beto'] })], [], personal);

    expect(works.map((w) => w.responsible)).toEqual(['ana', 'ana', 'beto']);
    expect(works.flatMap((w) => w.blocks)).toEqual([]);
    expect(people).toEqual(['ana', 'beto']);
  });
});

describe('the rest of what an issue says', () => {
  it("copies the attempts and the runner's claim", () => {
    const { works } = map([issue(10, { labels: ['ronin', 'ronin:in-progress', 'ronin:attempts-2', 'ronin:runner-media'] })]);

    expect(works[0].attempts).toBe(2);
    expect(works[0].runnerId).toBe('media');
  });

  it('ties a portal issue to its request, by the request or by the marker in its body', () => {
    const issues = [
      issue(10, { labels: ['ronin', 'ronin:portal', 'ronin:issue-fix'] }),
      issue(11, { labels: ['ronin', 'ronin:portal', 'ronin:issue-fix'], body: 'Pedido\n<!-- ronin:portal P-8 -->' }),
      issue(12, { labels: ['ronin', 'ronin:portal', 'ronin:issue-fix'] }),
    ];

    const { works, anomalies } = map(issues, [], ctx({ requestOfIssue: new Map([[10, 7]]), requestNumbers: new Set([7, 8]) }));

    expect(works.map((w) => [w.origin, w.requestNumber])).toEqual([
      ['request', 7],
      ['request', 8],
      ['assigned', null],
    ]);
    expect(anomalies.map((a) => [a.what, a.number])).toEqual([['request.not_found', 12]]);
  });

  it("reads the Linear issue from its bot's linkback, or from a slice PR's line", () => {
    const linkback = { author: 'linear', body: '<!-- linear-linkback -->\n<p><a href="https://linear.app/acme/issue/ENG-12/slug">ENG-12</a></p>' };
    const body = checklist('- [ ] Slice 1: Arreglo — PR: #21');

    const { works } = map(
      [issue(10, { comments: [linkback] }), issue(11, { labels: ['ronin', 'ronin:in-progress'], body })],
      [pr(21, { headRefName: 'ronin/11/slice-1', body: 'Cambio\n\n<!-- ronin:linear -->\nPart of ENG-13' })],
    );

    expect(works.map((w) => w.linear)).toEqual([
      { id: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12/slug' },
      { id: 'ENG-13', url: '' },
    ]);
  });

  it("notes a ronin label it doesn't know and two states at once", () => {
    const { anomalies } = map([issue(10, { labels: ['ronin', 'ronin:ready', 'ronin:in-progress', 'ronin:raro', 'ronin:attempts-1'] })]);

    expect(anomalies.map((a) => [a.what, a.detail])).toEqual([
      ['labels.conflict', 'más de un estado: ronin:ready, ronin:in-progress'],
      ['label.unknown', 'ronin:raro'],
    ]);
  });

  it('leaves out what has no ronin label', () => {
    const { works } = map([issue(10, { labels: ['bug'] })]);

    expect(works).toEqual([]);
  });
});
