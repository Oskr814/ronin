// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { doc } from '@apps/dashboard/src/pages/item/test-view.js';
import { PrState } from './PrState.js';

const chips = (container: HTMLElement) => [...container.querySelectorAll('.prstate .chip')].map((c) => c.textContent);

afterEach(cleanup);

// The PR's tab says only what its head doesn't (#1231).
describe('PrState', () => {
  it("says nothing of an open PR the head already tells: open, its checks, that it isn't approved", () => {
    // Arrange
    const open = doc({ number: 42, state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', autoMerge: true, decisions: [] });

    // Act
    const { container } = render(<PrState doc={open} />);

    // Assert
    expect(container.querySelector('.prstate')).toBeNull();
  });

  it('names who approved it or asked for changes', () => {
    // Arrange
    const approved = doc({ number: 42, state: 'OPEN', reviewDecision: 'APPROVED', decisions: [{ author: 'beto-dev', state: 'APPROVED' }] as never });
    const partly = doc({ number: 42, state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', decisions: [{ author: 'beto-dev', state: 'APPROVED' }] as never });
    const changes = doc({
      number: 42,
      state: 'OPEN',
      reviewDecision: 'CHANGES_REQUESTED',
      decisions: [{ author: 'ana-dev', state: 'CHANGES_REQUESTED' }] as never,
    });

    // Act
    const shown = [approved, partly, changes].map((d) => {
      const { container, unmount } = render(<PrState doc={d} />);
      const said = chips(container);
      unmount();

      return said;
    });

    // Assert
    expect(shown).toEqual([['aprobado por beto-dev'], ['aprobado por beto-dev, faltan aprobaciones'], ['cambios pedidos por ana-dev']]);
  });

  it('says how it ended', () => {
    // Arrange
    const merged = doc({ state: 'MERGED' });

    // Act
    const { container } = render(<PrState doc={merged} />);

    // Assert
    expect(chips(container)).toEqual(['mergeado']);
  });
});
