// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Card } from './Card.js';
import { Composer } from './Composer.js';
import { Conversation } from './Conversation.js';
import { MessageView, Thread, type ThreadParts } from './Thread.js';
import type { Message } from './types.js';

// The conversation every talk with ronin shows (#841, #964). Invented data.

afterEach(cleanup);

const parts: ThreadParts = {
  when: () => 'hace 2 min',
  text: (m) => <p>{m.text}</p>,
  note: (m) => (m.status === 'queued' ? 'en cola' : null),
};
const message = (over: Partial<Message>): Message => ({ id: '1', author: 'ana-dev', fromAgent: false, at: '', text: 'Hola', status: 'done', ...over });

describe('the chat of a conversation', () => {
  it("draws ronin's answers as text with their steps folded, the people's in a bubble on the right, their files and the notices", () => {
    // Arrange
    const steps = ['Leyó src/cart.ts', 'Leyó src/total.ts', 'Buscó «descuento»'];

    // Act
    const { container } = render(
      <Thread label="Mensajes">
        <MessageView m={message({ status: 'queued', files: [{ name: 'carrito.png', size: 2048, href: '/a/1' }] })} parts={parts} />
        <MessageView
          m={message({ id: '2', author: 'ronin', fromAgent: true, text: 'Ya está.', at: '2026-12-01T10:00:00Z', endedAt: '2026-12-01T10:00:12Z', steps })}
          parts={parts}
        />
        <MessageView m={message({ id: '3', author: 'ronin', fromAgent: true, status: 'notice', text: 'Se detuvo el spec.' })} parts={parts} />
        <MessageView m={message({ id: '4', author: 'luis-qa', team: true, text: '¿Por sucursal?' })} parts={parts} />
      </Thread>,
    );

    // Assert
    const msgs = [...container.querySelectorAll('.chat .msg')];
    expect(msgs.map((m) => m.className)).toEqual(['msg mine', 'msg ai', 'msg team']);
    expect(msgs[0]!.querySelector('.who')?.textContent).toBe('ana-dev hace 2 min · en cola');
    expect(container.querySelector('.att-f')?.getAttribute('href')).toBe('/a/1');
    expect(container.querySelector('.att-f .z')?.textContent).toBe('2 KB');
    expect(msgs[1]!.querySelector('.who')).toBeNull();
    expect(msgs[1]!.querySelector('.cv-how summary')?.textContent).toBe('Cómo lo hizo12 s');
    expect(msgs[1]!.querySelector('.cv-how')?.hasAttribute('open')).toBe(false);
    expect(msgs[2]!.querySelector('.who')?.textContent).toContain('luis-qa');
    expect(container.querySelector('.chat-mark.note')?.textContent).toBe('Se detuvo el spec.');
  });

  it('shows only the step going on, with its time, while ronin answers', () => {
    // Act
    const { container } = render(
      <MessageView
        m={message({
          author: 'ronin',
          fromAgent: true,
          status: 'working',
          text: '',
          at: new Date().toISOString(),
          steps: ['Leyó src/cart.ts', 'Leyó src/total.ts'],
        })}
        parts={parts}
      />,
    );

    // Assert
    expect(container.querySelector('.sw-now')?.textContent).toBe('Leyendo src/total.ts…');
    expect(container.querySelector('.sw-time')?.textContent).toBe('0 s');
    expect(container.querySelector('.cv-how')?.hasAttribute('open')).toBe(false);
  });

  it('puts what ronin proposes in a card with its buttons at the foot', () => {
    // Act
    const { container } = render(
      <Card title="Crear un issue" sub={<span>· espera que lo confirmes</span>} actions={<button className="btn-s primary">Crear el issue</button>}>
        <p>El total con un cupón del 100 %</p>
      </Card>,
    );

    // Assert
    expect(container.querySelector('.cv-card > .who')?.textContent).toBe('Crear un issue· espera que lo confirmes');
    expect(container.querySelector('.cv-card > :last-child')?.className).toBe('cv-acts');
  });

  it('starts a new conversation with the box under a title and the suggestions below, and then the box goes to the foot', () => {
    // Arrange
    const box = <Composer text="" onText={() => {}} onSend={() => {}} sendKey="ctrl-enter" placeholder="" label="Mensaje" canSend={false} />;

    // Act
    const fresh = render(
      <Conversation
        label="Mensajes"
        composer={box}
        start={{ title: '¿En qué trabajamos?', suggestions: <button className="btn-s">Comparar dos librerías</button> }}
      />,
    ).container;
    const order = [...fresh.querySelector('.cv')!.children].map((e) => e.tagName.toLowerCase() + (e.className ? `.${e.className.split(' ')[0]}` : ''));
    cleanup();
    const going = render(
      <Conversation label="Mensajes" composer={box}>
        <MessageView m={message({})} parts={parts} />
      </Conversation>,
    ).container;

    // Assert
    expect(order).toEqual(['h2', 'div.chat-composer', 'div.spec-chips']);
    expect(going.querySelector('.cv')?.classList.contains('cv-new')).toBe(false);
    expect([...going.querySelector('.cv')!.children].map((e) => e.className.split(' ')[0])).toEqual(['chat', 'chat-composer']);
  });

  it('keeps the height of one line when the first letter is written', () => {
    // Arrange: jsdom doesn't measure. One line of 24 px, plus the padding of .chat-composer, which scrollHeight includes.
    const style = document.createElement('style');
    style.textContent = 'textarea { box-sizing: content-box; padding: 2px 0; border: 0; }';
    document.head.append(style);
    const measured = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(28);
    const box = (text: string) => (
      <Composer text={text} onText={() => {}} onSend={() => {}} sendKey="ctrl-enter" placeholder="" label="Mensaje" canSend={text !== ''} />
    );

    // Act
    const { rerender } = render(box(''));
    const empty = screen.getByRole('textbox').style.height;
    rerender(box('H'));
    const written = screen.getByRole('textbox').style.height;
    measured.mockRestore();
    style.remove();

    // Assert
    expect(empty).toBe('24px');
    expect(written).toBe('24px');
  });

  it('measures the box again when it takes its width, so its placeholder no longer takes many lines (#1174)', () => {
    // Arrange: jsdom doesn't measure. Narrow, the placeholder takes five lines; wide, one.
    const style = document.createElement('style');
    style.textContent = 'textarea { box-sizing: content-box; padding: 2px 0; border: 0; }';
    document.head.append(style);
    let narrow = true;
    const measured = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => (narrow ? 124 : 28));
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => (narrow ? 40 : 400));
    let resized: () => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          resized = fn;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(
      <Composer
        text=""
        onText={() => {}}
        onSend={() => {}}
        sendKey="ctrl-enter"
        placeholder="Pide un cambio en el prototipo…"
        label="Mensaje"
        canSend={false}
      />,
    );
    const before = screen.getByRole('textbox').style.height;

    // Act
    narrow = false;
    resized();
    const after = screen.getByRole('textbox').style.height;
    measured.mockRestore();
    width.mockRestore();
    vi.unstubAllGlobals();
    style.remove();

    // Assert
    expect(before).toBe('120px');
    expect(after).toBe('24px');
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

  it('stops ronin from the round button while it answers and nothing is written, and sends once something is', () => {
    // Arrange
    const stop = vi.fn();
    const sent = vi.fn();
    const box = (text: string) => (
      <Composer text={text} onText={() => {}} onSend={sent} sendKey="ctrl-enter" placeholder="" label="Mensaje" canSend={text !== ''} onStop={stop} />
    );

    // Act
    const { rerender } = render(box(''));
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }));
    rerender(box('Y el correo'));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    // Assert
    expect(stop).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull();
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
