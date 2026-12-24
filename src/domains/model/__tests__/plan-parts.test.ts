import { describe, expect, it } from 'vitest';
import { planMark, refusedChange, type PlanChange, type PlanPart } from '../plan-parts.js';

// What a plan takes from the chat (#1241): 1 started, 2 to 4 didn't, and 4 needs 3.
const part = (position: number, over: Partial<PlanPart> = {}): PlanPart => ({
  id: String(position),
  position,
  title: `La ${position}`,
  body: 'Su detalle',
  dependsOn: [],
  covers: [],
  started: false,
  ...over,
});
const plan = { workId: '1', target: 12, closed: null, parts: [part(1, { started: true }), part(2), part(3), part(4, { dependsOn: [3] })] };
const add = { kind: 'add' as const, title: 'Nueva', body: 'Su detalle', dependsOn: [] as number[] };

describe("a change in a plan's parts", () => {
  it.each([
    ['the title of one that didn’t start', { kind: 'edit', part: 2, title: 'Otra' }],
    ['the requirements one covers', { kind: 'edit', part: 2, covers: ['R1'] }],
    ['what one needs', { kind: 'edit', part: 4, dependsOn: [1, 2] }],
    ['a new one in the middle', { ...add, at: 2, dependsOn: [1] }],
    ['a new one at the end', { ...add, dependsOn: [4] }],
    ['one less, in the middle', { kind: 'remove', part: 2 }],
  ] as Array<[string, PlanChange]>)('takes %s', (_what, change) => {
    expect(refusedChange(plan, change)).toBeNull();
  });

  it.each([
    ['one that started', { kind: 'edit', part: 1, title: 'Otra' }, 'La parte 1 ya empezó'],
    ['removing one that started', { kind: 'remove', part: 1 }, 'La parte 1 ya empezó'],
    ['one that isn’t there', { kind: 'remove', part: 9 }, 'no tiene una parte 9'],
    ['a new one before one that started', { ...add, at: 1 }, 'desde la 2'],
    ['a new one past the end', { ...add, at: 6 }, 'de la 1 a la 5'],
    ['one that needs a later one', { kind: 'edit', part: 2, dependsOn: [3] }, 'solo de las anteriores'],
    ['a new one that needs itself', { ...add, at: 3, dependsOn: [3] }, 'solo de las anteriores'],
    ['removing one another needs, naming it', { kind: 'remove', part: 3 }, 'depende la parte 4'],
    ['what is already so', { kind: 'edit', part: 2, title: 'La 2' }, 'ya está así'],
  ] as Array<[string, PlanChange, string]>)('refuses %s', (_what, change, why) => {
    expect(refusedChange(plan, change)).toContain(why);
  });

  it('refuses to renumber one that started after it, since its branch goes by its number', () => {
    const later = { ...plan, parts: [part(1), part(2, { started: true })] };

    expect(refusedChange(later, { kind: 'remove', part: 1 })).toContain('La parte 2 ya empezó');
  });

  it('refuses to leave the plan without parts, and any change once the work ended', () => {
    expect(refusedChange({ closed: null, parts: [part(1)] }, { kind: 'remove', part: 1 })).toContain('única parte');
    expect(refusedChange({ ...plan, closed: 'Ya terminó.' }, add)).toBe('Ya terminó.');
  });

  it('is asked on the plan as it was: another title or order is another plan, one that started isn’t', () => {
    const [one, two, ...rest] = plan.parts;

    expect(planMark({ ...plan, parts: [one!, { ...two!, title: 'Otra' }, ...rest] })).not.toBe(planMark(plan));
    expect(planMark({ ...plan, parts: [two!, one!, ...rest] })).not.toBe(planMark(plan));
    expect(planMark({ ...plan, parts: [one!, { ...two!, started: true }, ...rest] })).toBe(planMark(plan));
  });
});
