import { describe, expect, it } from 'vitest';
import type { ChangeText } from '@platform/integrations/contract/code-content.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { planImport, type PlanInput } from '../imports/plan.js';

// The review of an import (#1292): each issue with the pull requests found
// for it, which ones are marked, and the repo its work goes to.

const WEB = 'northwind/shoppingcart';
const API = 'northwind/api';
const work = (key: string, status: 'open' | 'closed' = 'open') =>
  ({
    ref: { connectionId: '1', kind: 'work', id: `id-${key}` },
    key,
    title: key,
    url: '',
    status,
    stateName: status,
    closedReason: null,
  }) as unknown as ExternalWork;
const pr = (number: number, over: Partial<ChangeText> = {}): ChangeText => ({
  number,
  title: `PR ${number}`,
  body: '',
  branch: `rama-${number}`,
  url: `https://github.com/${WEB}/pull/${number}`,
  state: 'open',
  draft: false,
  headSha: 'a'.repeat(40),
  author: { id: '1', login: 'ana' },
  createdAt: new Date('2026-12-01'),
  updatedAt: new Date('2026-12-01'),
  closes: [],
  ...over,
});
const plan = (over: Partial<PlanInput>) =>
  planImport({ works: [work('PROJ-1'), work('PROJ-2')], changes: new Map(), repos: [WEB, API], repo: WEB, known: new Map(), taken: new Set(), ...over });

describe('planImport', () => {
  it('marks the one its branch names, open, merged or closed, and proposes a mention without marking it', () => {
    // Arrange
    const changes = new Map([[WEB, [pr(5, { branch: 'PROJ-1', state: 'merged' }), pr(6, { body: 'Ver PROJ-1' })]]]);

    // Act
    const [first, second] = plan({ changes });

    // Assert
    expect(first!.prs.map((p) => [p.number, p.state, p.why, p.picked])).toEqual([
      [5, 'merged', 'branch', true],
      [6, 'open', 'mention', false],
    ]);
    expect(second!.prs).toEqual([]);
  });

  it('leaves one of several issues unsure in each of them, with the others it names', () => {
    // Arrange
    const changes = new Map([[WEB, [pr(5, { body: 'Closes PROJ-1, PROJ-2' })]]]);

    // Act
    const issues = plan({ changes });

    // Assert
    expect(issues.map((i) => i.prs.map((p) => [p.unsure, p.picked, p.others]))).toEqual([[[true, false, ['PROJ-2']]], [[true, false, ['PROJ-1']]]]);
  });

  it("puts each issue in the repo of its pull requests, and keeps another repo's unmarked", () => {
    // Arrange
    const changes = new Map([
      [WEB, [pr(5, { branch: 'PROJ-1' })]],
      [API, [pr(7, { branch: 'PROJ-1-a' }), pr(8, { branch: 'PROJ-1-b' })]],
    ]);

    // Act
    const [first, second] = plan({ changes });

    // Assert
    expect(first!.repo).toBe(API);
    expect(first!.prs.map((p) => [p.repo, p.picked])).toEqual([
      [WEB, false],
      [API, true],
      [API, true],
    ]);
    expect(second!.repo).toBe(WEB);
  });

  it("leaves out the pull requests the model has, and every one of an issue with ronin's own", () => {
    // Arrange
    const changes = new Map([[WEB, [pr(5, { branch: 'PROJ-1' }), pr(6, { branch: 'PROJ-2' })]]]);

    // Act
    const [first, second] = plan({ changes, taken: new Set([`${WEB}#5`]), known: new Map([['id-PROJ-2', { repo: API, own: true }]]) });

    // Assert
    expect(first!.prs).toEqual([]);
    expect(second).toMatchObject({ inRonin: true, repo: API, prs: [] });
  });

  it("keeps a GitHub issue in its own repo, and one of a repo that isn't the workspace's nowhere", () => {
    // Act
    const issues = plan({ works: [work(`${API}#3`), work('contoso/contoso#4')] });

    // Assert
    expect(issues.map((i) => i.repo)).toEqual([API, null]);
  });
});
