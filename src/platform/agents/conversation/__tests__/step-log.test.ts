import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saidSteps, StepLog, type Step } from '../step-log.js';

// What ronin does to answer, in order, with what it said before each step.

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const started = (first?: Step[]) => {
  const saved: Step[][] = [];
  const log = new StepLog(async (lines) => void saved.push(lines), first);

  return { log, saved };
};

describe("an answer's steps", () => {
  it('puts what it said before the step that came after it, and only its last words are its answer', () => {
    // Arrange
    const { log } = started();

    // Act
    const saying = [log.heard('Reviso el'), log.heard('Reviso el carrito.')];
    log.add('Leyó src/cart.ts');
    log.add('Leyó src/total.ts');
    saying.push(log.heard('Reviso el carrito.'), log.heard('Reviso el carrito.\n\nCorrijo el total.'));
    log.add('Editó src/total.ts');
    saying.push(log.heard('Reviso el carrito.\n\nCorrijo el total.\n\nListo.'));
    log.answered('Listo.');

    // Assert
    expect(saying).toEqual(['Reviso el', 'Reviso el carrito.', null, 'Corrijo el total.', 'Listo.']);
    expect(log.lines).toEqual([{ said: 'Reviso el carrito.' }, 'Leyó src/cart.ts', 'Leyó src/total.ts', { said: 'Corrijo el total.' }, 'Editó src/total.ts']);
  });

  it('keeps what it said right before its answer, without a step between', () => {
    // Arrange
    const { log } = started();
    log.add('Leyó src/cart.ts');

    // Act
    log.heard('Ya lo tengo.\n\nListo.');
    log.answered('Listo.');

    // Assert
    expect(log.lines).toEqual(['Leyó src/cart.ts', { said: 'Ya lo tengo.' }]);
  });

  it('saves at most every second, once for the steps that came together, and not after it ends', () => {
    // Arrange
    const { log, saved } = started(['Revisando el spec']);
    log.add('Leyó a.ts');
    vi.advanceTimersByTime(0);

    // Act
    log.add('Leyó b.ts');
    log.add('Leyó b.ts');
    log.add('Leyó c.ts');
    vi.advanceTimersByTime(1_000);
    log.add('Leyó d.ts');
    log.end();
    vi.advanceTimersByTime(5_000);

    // Assert
    expect(saved).toEqual([
      ['Revisando el spec', 'Leyó a.ts'],
      ['Revisando el spec', 'Leyó a.ts', 'Leyó b.ts', 'Leyó c.ts'],
    ]);
  });

  it('reads what was kept apart before, a paragraph each', () => {
    // Act
    const steps = [saidSteps('Reviso el flag.\n\nCorrijo el total.'), saidSteps('')];

    // Assert
    expect(steps).toEqual([[{ said: 'Reviso el flag.' }, { said: 'Corrijo el total.' }], []]);
  });
});
