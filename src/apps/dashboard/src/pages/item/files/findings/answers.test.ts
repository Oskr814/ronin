import { describe, expect, it } from 'vitest';
import { activeAnswer, shownFindings } from './answers.js';
import { finding } from './test-findings.js';

// The marks of the answer looked at (#1149, part 5). Invented: who may apply a coupon.
const ROLES = finding({ id: 'm1', kind: 'covered' });
const SERVICE = finding({ id: 'm2', kind: 'covered', path: 'src/coupons/service.ts' });
const TALKED = finding({ id: 'm3', kind: 'covered', talked: true });
const BUG = finding({ id: 'f1' });
const ANSWERS = [
  { conversation: 'c1', n: 5, ids: ['m2'] },
  { conversation: 'c1', n: 2, ids: ['m1', 'f1'] },
];

describe('the marks Archivos shows', () => {
  it('are the last answer’s, unless an earlier one was chosen', () => {
    const last = activeAnswer(ANSWERS, null);
    const chosen = activeAnswer(ANSWERS, { conversation: 'c1', n: 2 });
    const gone = activeAnswer(ANSWERS, { conversation: 'c9', n: 1 });

    expect([last?.n, chosen?.n, gone?.n]).toEqual([5, 2, 5]);
  });

  it('keep every finding, and of the «covered» marks the active answer’s and those added to the chat', () => {
    const all = [ROLES, SERVICE, TALKED, BUG];

    const shown = shownFindings(all, ANSWERS[0]!).map((f) => f.id);
    const none = shownFindings(all, null).map((f) => f.id);

    expect(shown).toEqual(['m2', 'm3', 'f1']);
    expect(none).toEqual(['m3', 'f1']);
  });
});
