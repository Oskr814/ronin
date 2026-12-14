// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexMeter, showsCodex, windowName } from './CodexMeter.js';

// A Codex account in the status bar (#1004): the windows codex measured.

const reset = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const codex = (detail: Record<string, unknown>) =>
  ({ resource: 'codex:equipo', kind: 'codex', name: 'equipo', state: 'available', source: 'codex-run', measuredAt: reset(-0.1), ...detail }) as never;

afterEach(cleanup);

describe('CodexMeter', () => {
  it('shows its shortest window on the bar and the next beside it', () => {
    // Arrange
    const quota = codex({
      windows: [
        { utilization: 0.4, minutes: 300, resetsAt: reset(2) },
        { utilization: 0.8, minutes: 10_080, resetsAt: reset(72) },
      ],
      plan: 'plus',
    });

    // Act
    const { container } = render(<CodexMeter quota={quota} />);

    // Assert
    const meter = container.querySelector('.meter')!;
    expect(meter.textContent).toBe('Codex equipo40% 5 h80% semana');
    expect(meter.getAttribute('title')).toContain('(plan plus)');
  });

  it("a free plan's single window of 30 days", () => {
    // Arrange
    const quota = codex({ windows: [{ utilization: 0.05, minutes: 43_200, resetsAt: reset(500) }], plan: 'free' });

    // Act
    const { container } = render(<CodexMeter quota={quota} />);

    // Assert
    expect(container.querySelector('.meter b')!.textContent).toBe('5% 30 días');
  });

  it('while out, until when', () => {
    // Arrange
    const quota = codex({ state: 'exhausted', resetAt: reset(2), windows: [{ utilization: 1, minutes: 300, resetsAt: reset(2) }] });

    // Act
    const { container } = render(<CodexMeter quota={quota} />);

    // Assert
    expect(container.querySelector('.meter.out b')!.textContent).toContain('sin cuota hasta');
  });

  it('appears once measured or while out, not before', () => {
    // Arrange
    const never = codex({});
    const measured = codex({ windows: [{ utilization: 0, minutes: 300, resetsAt: reset(1) }] });
    const lost = codex({ state: 'exhausted', resetAt: reset(1), reason: 'login' });

    // Act
    const shown = [never, measured, lost].map(showsCodex);

    // Assert
    expect(shown).toEqual([false, true, true]);
  });
});

describe('windowName', () => {
  it('names each length', () => {
    // Act
    const names = [300, 10_080, 43_200, null].map(windowName);

    // Assert
    expect(names).toEqual(['5 h', 'semana', '30 días', 'ventana']);
  });
});
