// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Composer } from './Composer.js';
import { MessageView, Thread, type ThreadParts } from './Thread.js';
import type { Message } from './types.js';

// The chat every conversation with ronin shows (#841). Invented data.

afterEach(cleanup);

const parts: ThreadParts = {
  avatar: (m) => <span className="av">{m.author[0]}</span>,
  when: () => 'hace 2 min',
  text: (m) => <p>{m.text}</p>,
  working: (m) => <p>{(m.steps ?? []).at(-1)}</p>,
  pending: (m) => (m.status === 'queued' ? 'en cola' : null),
};
const message = (over: Partial<Message>): Message => ({ id: '1', author: 'ana-dev', fromAgent: false, at: '', text: 'Hola', status: 'done', ...over });

describe('the chat of a conversation', () => {
  it("draws ronin's messages on the left and the people's on the right, with their files, its steps and the notices", () => {
    const { container } = render(
      <Thread label="Mensajes">
        <MessageView m={message({ status: 'queued', files: [{ name: 'carrito.png', size: 2048, href: '/a/1' }] })} parts={parts} />
        <MessageView m={message({ id: '2', author: 'ronin', fromAgent: true, status: 'working', text: '', steps: ['Leyó src/cart.ts'] })} parts={parts} />
        <MessageView m={message({ id: '3', author: 'ronin', fromAgent: true, status: 'notice', text: 'Se detuvo el spec.' })} parts={parts} />
      </Thread>,
    );

    const msgs = [...container.querySelectorAll('.chat .msg')];

    expect(msgs.map((m) => m.classList.contains('mine'))).toEqual([true, false]);
    expect(msgs[0]!.textContent).toContain('· en cola');
    expect(container.querySelector('.att-f')?.getAttribute('href')).toBe('/a/1');
    expect(container.querySelector('.att-f .z')?.textContent).toBe('2 KB');
    expect(msgs[1]!.textContent).toContain('Leyó src/cart.ts');
    expect(container.querySelector('.chat-mark.note')?.textContent).toBe('Se detuvo el spec.');
  });

  it('sends with Ctrl+Enter in the tablero and with Enter in the portal, never while ronin answers', () => {
    const sent = vi.fn();
    function Box({ sendKey, disabled }: { sendKey: 'enter' | 'ctrl-enter'; disabled?: boolean }) {
      const [text, setText] = useState('Hola');

      return (
        <Composer
          text={text}
          onText={setText}
          onSend={sent}
          sendKey={sendKey}
          placeholder=""
          label={`Mensaje ${sendKey}`}
          canSend={text.trim() !== ''}
          disabled={disabled ?? false}
        />
      );
    }
    render(
      <>
        <Box sendKey="ctrl-enter" />
        <Box sendKey="enter" />
        <Box sendKey="enter" disabled />
      </>,
    );
    const [tablero, portal, busy] = screen.getAllByRole('textbox');

    fireEvent.keyDown(tablero!, { key: 'Enter' });
    fireEvent.keyDown(tablero!, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(portal!, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(portal!, { key: 'Enter' });
    fireEvent.keyDown(busy!, { key: 'Enter' });

    expect(sent).toHaveBeenCalledTimes(2);
  });

  it('takes the files pasted or picked only when the conversation takes files', () => {
    const files = vi.fn();
    const { container } = render(
      <Composer text="" onText={() => {}} onSend={() => {}} sendKey="enter" placeholder="" label="Mensaje" canSend={false} onFiles={files} />,
    );
    const png = new File(['x'], 'carrito.png', { type: 'image/png' });

    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [png] } });
    cleanup();
    const none = render(<Composer text="" onText={() => {}} onSend={() => {}} sendKey="enter" placeholder="" label="Mensaje" canSend={false} />);

    expect(files).toHaveBeenCalledWith([png]);
    expect(none.container.querySelector('input[type=file]')).toBeNull();
  });
});
