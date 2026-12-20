import { describe, expect, it } from 'vitest';
import { TurnText } from './turn-text.js';

// The text of a turn as claude's stream says it (#1167): a piece that comes
// twice, a block that starts again or a subagent's text don't repeat it.

let uuid = 0;
const ev = (event: unknown, extra: Record<string, unknown> = {}) => ({ type: 'stream_event', uuid: `u${++uuid}`, event, ...extra });
const messageStart = () => ev({ type: 'message_start' });
const blockStart = (index: number) => ev({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
const delta = (index: number, text: string, extra: Record<string, unknown> = {}) =>
  ev({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, extra);
const whole = (...texts: string[]) => ({ type: 'assistant', message: { content: texts.map((text) => ({ type: 'text', text })) } });

describe('the text of a turn (#1167)', () => {
  it('adds up the pieces of each message, one message after the other', () => {
    // Arrange
    const words = new TurnText();

    // Act
    words.stream(messageStart());
    words.stream(blockStart(0));
    words.stream(delta(0, 'Voy a '));
    words.stream(delta(0, 'leer.'));
    words.stream(messageStart());
    words.stream(blockStart(0));
    words.stream(delta(0, '**Listo**'));

    // Assert
    expect(words.said).toBe('Voy a leer.');
    expect(words.text).toBe('Voy a leer.\n\n**Listo**');
  });

  it('counts a piece that comes twice once', () => {
    // Arrange
    const words = new TurnText();
    words.stream(messageStart());
    const piece = delta(0, 'Para entender el despliegue');

    // Act
    words.stream(piece);
    const again = words.stream(piece);

    // Assert
    expect(again).toBe(false);
    expect(words.text).toBe('Para entender el despliegue');
  });

  it('starts a block that starts again from nothing', () => {
    // Arrange
    const words = new TurnText();
    words.stream(messageStart());
    words.stream(blockStart(0));
    words.stream(delta(0, 'Para entender'));

    // Act
    words.stream(blockStart(0));
    words.stream(delta(0, 'Para entender el despliegue'));

    // Assert
    expect(words.text).toBe('Para entender el despliegue');
  });

  it("takes a block's whole text over its pieces once it's done", () => {
    // Arrange
    const words = new TurnText();
    words.stream(messageStart());
    words.stream(blockStart(0));
    words.stream(delta(0, 'Hola'));
    words.stream(delta(0, 'Hola'));

    // Act
    const changed = words.settle(whole('Hola'));

    // Assert
    expect(changed).toBe(true);
    expect(words.text).toBe('Hola');
  });

  it('keeps the blocks of a message in their order when the whole one is the last', () => {
    // Arrange
    const words = new TurnText();
    words.stream(messageStart());
    words.stream(blockStart(0));
    words.stream(delta(0, 'Uno. '));
    words.settle(whole('Uno. '));
    words.stream(blockStart(2));
    words.stream(delta(2, 'Dos'));

    // Act
    words.settle(whole('Dos.'));

    // Assert
    expect(words.text).toBe('Uno. Dos.');
  });

  it("leaves a subagent's text out", () => {
    // Arrange
    const words = new TurnText();
    words.stream(messageStart());
    words.stream(delta(0, 'Lo busco.'));

    // Act
    const streamed = words.stream(delta(0, 'texto del subagente', { parent_tool_use_id: 'toolu_1' }));
    const settled = words.settle({ ...whole('texto del subagente'), parent_tool_use_id: 'toolu_1' });

    // Assert
    expect(streamed).toBe(false);
    expect(settled).toBe(false);
    expect(words.text).toBe('Lo busco.');
  });
});
