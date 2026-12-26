// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemPage } from '@apps/dashboard/src/pages/item/model.js';

const slow = vi.hoisted(() => ({ is: true }));
vi.mock('@apps/dashboard/src/shell/hooks.js', () => ({ isSlowLook: () => slow.is, useShellVersion: () => 0 }));

const { Looking } = await import('./Looking.js');
const page = (data: unknown) => ({ item: { id: 'acme/tienda#1' }, detail: { data, error: null } }) as unknown as ItemPage;

afterEach(cleanup);
beforeEach(() => {
  slow.is = true;
});

const line = (box: HTMLElement) => box.querySelector('.line')?.className ?? null;
const said = () => screen.queryByRole('status')?.textContent ?? null;

describe('a slow read of the item open', () => {
  it('draws its line, and says it to a screen reader', () => {
    const { container } = render(<Looking v={page({})} />);

    expect([line(container), said()]).toEqual(['line', 'Actualizando…']);
  });

  it('is not said with nothing to show yet: the skeleton does', () => {
    const { container } = render(<Looking v={page(null)} />);

    expect([line(container), said()]).toEqual([null, null]);
  });

  it('runs its line to the end when it lands, and then takes it away', () => {
    const { container, rerender } = render(<Looking v={page({})} />);
    slow.is = false;
    rerender(<Looking v={page({})} />);
    const landed = [line(container), said()];
    const ended = Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' });
    fireEvent(container.querySelector('.line')!, ended);

    expect([landed, line(container)]).toEqual([['line end', null], null]);
  });
});
