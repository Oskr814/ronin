// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageView, type ThreadParts } from './Thread.js';
import type { Message } from './types.js';

// How ronin got to its answer, in every conversation. Invented data.

afterEach(cleanup);

const parts: ThreadParts = { when: () => '', text: (m) => <p>{m.text}</p> };
const answer = (over: Partial<Message>): Message => ({
  id: '2',
  author: 'ronin',
  fromAgent: true,
  at: '2026-12-01T10:00:00Z',
  text: 'Listo.',
  status: 'done',
  steps: [{ said: 'Reviso el `carrito`.' }, 'Leyó src/cart.ts', { said: 'Corrijo el total.' }, 'Editó src/total.ts', 'Corrió «pnpm test»'],
  ...over,
});

describe('how ronin got to its answer', () => {
  it('folds what it said with what it did after, in order, over the answer', () => {
    // Act
    const { container } = render(<MessageView m={answer({ endedAt: '2026-12-01T10:01:12Z' })} parts={parts} />);

    // Assert
    const how = container.querySelector('.cv-how')!;
    expect(how.querySelector('summary')?.textContent).toBe('Cómo lo hizo1 min 12 s');
    expect(how.hasAttribute('open')).toBe(false);
    expect([...how.querySelectorAll('li')].map((li) => [...li.children].map((c) => c.textContent))).toEqual([
      ['Reviso el carrito.', 'Leyó src/cart.ts'],
      ['Corrijo el total.', 'Editó src/total.ts', 'Corrió «pnpm test»'],
    ]);
    expect(how.nextElementSibling?.textContent).toBe('Listo.');
  });

  it('shows only the last thing it said while it works, and all of it once opened, which stays open when it ends', () => {
    // Arrange
    const working = answer({ status: 'working', text: 'Actualizo el test.' });
    const { container, rerender } = render(<MessageView m={working} parts={parts} />);
    const folded = container.querySelector('.cv-saying')?.textContent;

    // Act
    const how = container.querySelector<HTMLDetailsElement>('.cv-how')!;
    how.open = true;
    fireEvent(how, new Event('toggle'));
    const opened = [...container.querySelectorAll('.cv-how li p')].map((p) => p.textContent);
    const twice = container.querySelector('.cv-saying');
    rerender(<MessageView m={answer({})} parts={parts} />);

    // Assert
    expect(folded).toBe('Actualizo el test.');
    expect(opened).toEqual(['Reviso el carrito.', 'Corrijo el total.', 'Actualizo el test.']);
    expect(twice).toBeNull();
    expect(container.querySelector<HTMLDetailsElement>('.cv-how')!.open).toBe(true);
    expect(container.querySelector('.bubble')?.textContent).toBe('Listo.');
  });

  it('shows its answer whole as it writes it, and nothing to open without steps', () => {
    // Arrange
    const text = 'El total quedó corregido.\n\n- Suma los cupones.';

    // Act
    const writing = render(<MessageView m={answer({ status: 'working', text })} parts={parts} />).container;
    const bare = render(<MessageView m={answer({ steps: [] })} parts={parts} />).container;

    // Assert
    expect(writing.querySelector('.cv-saying')).toBeNull();
    expect(writing.querySelector('.bubble')?.textContent).toBe(text);
    expect(bare.querySelector('.cv-how')).toBeNull();
  });
});
