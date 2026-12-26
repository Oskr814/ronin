import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { ReviewFinding } from '@domains/review/types.js';
import { anyUnfixed, kindOfReview, openFindings, routeFindings, shownOf, toFixFindings } from '../from-review.js';

const finding = (over: Partial<ReviewFinding>): ReviewFinding => ({
  path: 'src/a.ts',
  line: 2,
  type: 'bug',
  severity: 'important',
  category: 'Lógica',
  title: 'Un título',
  impact: 'Lo que pasa.',
  evidence: [],
  verification: { status: 'reasoned' },
  affectedCode: 'const b = 2;',
  ...over,
});

const file = (patch: string): ChangedFile => ({ path: 'src/a.ts', status: 'modified', additions: 3, deletions: 0, patch });

const BEFORE = file('@@ -1,1 +1,3 @@\n const a = 1;\n+const b = 2;\n+const c = 3;');
// The fix added a line above: what was on line 2 is now on line 3.
const AFTER = file('@@ -1,1 +1,4 @@\n const a = 1;\n+// arreglado\n+const b = 2;\n+const c = 3;');

describe('kindOfReview', () => {
  it('takes the kind the review gave, else tells it by its type', () => {
    // Arrange
    const given = finding({ type: 'bug', kind: 'assumption' });

    // Act
    const kinds = [kindOfReview(given), kindOfReview(finding({ type: 'decision' })), kindOfReview(finding({ type: 'improvement' }))];

    // Assert
    expect(kinds).toEqual(['assumption', 'decision', 'risk']);
  });
});

describe('routeFindings', () => {
  it('fixes bugs and risks, decides decisions and tells the rest', () => {
    // Arrange
    const bug = finding({ title: 'bug' });
    const risk = finding({ title: 'riesgo', type: 'improvement' });
    const decision = finding({ title: 'decisión', type: 'decision' });
    const decidedKind = finding({ title: 'decisión por kind', kind: 'decision' });
    const shortcut = finding({ title: 'atajo', kind: 'shortcut' });

    // Act
    const routed = routeFindings([shortcut, decision, bug, risk, decidedKind]);

    // Assert
    expect(routed.fix).toEqual([bug, risk]);
    expect(routed.decide).toEqual([decision, decidedKind]);
    expect(routed.tell).toEqual([shortcut]);
    expect(toFixFindings(routed)).toEqual([bug, risk, decision, decidedKind]);
  });
});

describe('shownOf', () => {
  const FIX = { fix: 'Validar antes.', suggestion: { kind: 'snippet' as const, code: 'validate();' } };

  it('keeps how grave and how sure it is, and what it suggests', () => {
    // Act
    const shown = shownOf(finding({ ...FIX, confidence: 'medium' }));

    // Assert
    expect(shown).toMatchObject({ kind: 'bug', severity: 'important', confidence: 'medium', fix: 'Validar antes.', fixCode: 'validate();' });
  });

  it('says no confidence on a decision', () => {
    expect(shownOf(finding({ type: 'decision', confidence: 'high' }))).not.toHaveProperty('confidence');
  });

  it('keeps a bug it could not fix as the bug it is, and one it chose to leave as a decision (#1450)', () => {
    // Arrange
    const routed = routeFindings([finding({ confidence: 'high' }), finding({ confidence: 'high' })]);
    const outcomes = [
      { n: 1, outcome: 'open' as const, note: 'Falta saber el límite.' },
      { n: 2, outcome: 'decided' as const, note: 'Se deja: el issue lo pide.' },
    ];

    // Act
    const [open, chosen] = openFindings(routed, outcomes, { before: [BEFORE], after: [BEFORE] });

    // Assert
    expect(open).toMatchObject({ kind: 'bug', severity: 'important', confidence: 'high', text: 'Falta saber el límite.' });
    expect(chosen).toMatchObject({ kind: 'decision' });
    expect(chosen).not.toHaveProperty('confidence');
    expect([anyUnfixed([open!]), anyUnfixed([chosen!])]).toEqual([true, false]);
  });

  it('leaves out the fix proposed before when the run said what it chose', () => {
    // Arrange
    const routed = routeFindings([finding({ ...FIX, type: 'decision' })]);
    const outcomes = [{ n: 1, outcome: 'decided' as const, note: 'Se eligió otra cosa.' }];

    // Act
    const [open] = openFindings(routed, outcomes, { before: [BEFORE], after: [BEFORE] });

    // Assert
    expect(open).toMatchObject({ text: 'Se eligió otra cosa.', severity: 'important' });
    expect(open).not.toHaveProperty('fix');
    expect(open).not.toHaveProperty('fixCode');
  });
});

describe('openFindings', () => {
  it('leaves out what was fixed or dismissed, and keeps what was decided as a decision with its note', () => {
    // Arrange
    const routed = routeFindings([finding({ title: 'arreglado' }), finding({ title: 'descartado' }), finding({ title: '¿Así?', type: 'decision' })]);
    const outcomes = [
      { n: 1, outcome: 'fixed' as const },
      { n: 2, outcome: 'dismissed' as const },
      { n: 3, outcome: 'decided' as const, note: 'Se eligió así porque el issue lo pide.' },
    ];

    // Act
    const open = openFindings(routed, outcomes, { before: [BEFORE], after: [BEFORE] });

    // Assert
    expect(open).toEqual([
      { path: 'src/a.ts', from: 2, to: 2, kind: 'decision', title: '¿Así?', text: 'Se eligió así porque el issue lo pide.', severity: 'important' },
    ]);
  });

  it("keeps a decision it wasn't told about, and drops a fix it wasn't told about", () => {
    // Arrange
    const routed = routeFindings([finding({ title: 'arreglo' }), finding({ title: '¿Así?', type: 'decision' })]);

    // Act
    const open = openFindings(routed, undefined, { before: [BEFORE], after: [BEFORE] });

    // Assert
    expect(open.map((f) => [f.title, f.kind, f.text])).toEqual([['¿Así?', 'decision', 'Lo que pasa.']]);
  });

  it('moves a finding to where its line went on the commit the fixes left', () => {
    // Arrange
    const routed = routeFindings([finding({ title: 'atajo', kind: 'shortcut', line: 2 })]);

    // Act
    const open = openFindings(routed, [], { before: [BEFORE], after: [AFTER] });

    // Assert
    expect(open).toEqual([{ path: 'src/a.ts', from: 3, to: 3, kind: 'shortcut', title: 'atajo', text: 'Lo que pasa.', severity: 'important' }]);
  });

  it('puts one left open where the run said, if that line is in the diff', () => {
    // Arrange
    const routed = routeFindings([finding({ title: 'no se pudo', line: 2 })]);
    const outcomes = [{ n: 1, outcome: 'open' as const, note: 'Falta saber el límite.', path: 'src/a.ts', line: 4 }];

    // Act
    const open = openFindings(routed, outcomes, { before: [BEFORE], after: [AFTER] });

    // Assert
    expect(open).toEqual([{ path: 'src/a.ts', from: 4, to: 4, kind: 'bug', title: 'no se pudo', text: 'Falta saber el límite.', severity: 'important' }]);
  });
});
