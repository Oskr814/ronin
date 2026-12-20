import { describe, expect, it } from 'vitest';
import { partsFrom, partSays, type SpecPart, type SpecThread, type TaskRow } from '../parts.js';
import { placeText } from '../parts-talk.js';
import { summaryTask } from '../summary.js';

// A spec's parts as they stand, and what the agent hears of the page it's written from (#1209).

const task = (position: number, state: string, more: Partial<TaskRow> = {}): TaskRow => ({
  position,
  title: `Parte ${position}`,
  state,
  needs: null,
  change: null,
  items: [`northwind/shoppingcart#${200 + position}`],
  ...more,
});
const says = (tasks: TaskRow[]) => partsFrom(tasks).parts.map(partSays);

describe("a spec's parts", () => {
  it('has in progress the one ronin implements, before one with its change open', () => {
    expect(says([task(1, 'in_review', { change: 'open' }), task(2, 'in_progress', { needs: [] }), task(3, 'pending')])).toEqual([
      'abierta',
      'en curso',
      'espera la parte 2',
    ]);
  });

  it('has the first with its change open, or the next one it can start', () => {
    expect(says([task(1, 'merged'), task(2, 'in_review', { change: 'open' }), task(3, 'in_review', { change: 'open', needs: [] })])).toEqual([
      'mergeada',
      'en curso',
      'abierta',
    ]);
    expect(says([task(1, 'merged'), task(2, 'pending', { needs: [1] }), task(3, 'pending', { needs: [1] })])).toEqual(['mergeada', 'en curso', 'por empezar']);
  });

  it('has none in progress once all merged', () => {
    const { current, parts } = partsFrom([task(1, 'merged'), task(2, 'merged')]);

    expect([current, parts.map((p) => p.state)]).toEqual([null, ['merged', 'merged']]);
  });
});

describe('what the agent hears of the page', () => {
  const thread = (tasks: TaskRow[]): SpecThread => {
    const { parts, current } = partsFrom(tasks);
    const spec: SpecPart = { position: null, title: 'Historial', page: 'a', items: ['a'], state: 'approved', waitsFor: null, open: false };

    return { work: '1', item: 'a', title: 'Historial', parts: [spec, ...parts], total: parts.length, current };
  };

  it('is to propose a change for the part in progress from a closed one, and only answer a question', () => {
    const t = thread([task(1, 'merged'), task(2, 'in_review', { change: 'open' })]);

    for (const here of [t.parts[0]!, t.parts[1]!]) {
      const text = placeText(t, here);
      expect(text).toContain('respóndelo y nada más');
      expect(text).toContain('`part.change`');
      expect(text).toContain('`issues.create`');
    }
  });

  it('is a new issue when no part has a branch, and to do it or note it in the others', () => {
    const t = thread([task(1, 'merged'), task(2, 'pending'), task(3, 'pending')]);
    const open = thread([task(1, 'in_review', { change: 'open' }), task(2, 'pending')]);

    expect(placeText(t, t.parts[1]!)).not.toContain('part.change');
    expect(placeText(t, t.parts[3]!)).toContain('queda anotado');
    expect(placeText(open, open.parts[1]!)).toContain('se hace en su rama');
  });
});

describe('the summary of a part that closed', () => {
  it('is asked for sealed, with what was said between marks', async () => {
    const prepared = await summaryTask(
      { position: 1, title: 'Lista', state: 'merged' },
      'ana-dev:\nDe a 20',
      ['- Aprobar el pull request #15: hecha'],
      '/wt',
      '/wt-out',
    ).prepare();

    expect(prepared).toMatchObject({ checkout: { kind: 'dir', dir: '/wt' }, sealed: { outputDir: '/wt-out' } });
    expect(prepared.prompt).toContain('De a 20');
    expect(prepared.prompt).toContain('La parte ya se aprobó y se mergeó');
    expect(prepared.prompt).toContain('- Aprobar el pull request #15: hecha');
    expect(prepared.prompt).toContain('/wt-out/summary.md');
  });
});
