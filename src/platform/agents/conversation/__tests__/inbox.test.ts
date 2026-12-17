import { describe, expect, it, vi } from 'vitest';
import { Inbox, type MessageStore } from '../inbox.js';

// What people write while ronin answers: to the answer under way, back to
// the queue when it can't take it, and what the answer read at the end.

type Message = { n: number; text: string };

function made(queue: Message[], opts: { tell?: (text: string) => boolean; write?: (m: Message) => Promise<string> } = {}) {
  const marks: string[] = [];
  const told: string[] = [];
  const store: MessageStore<Message> = {
    take: async () => queue.splice(0),
    mark: async (n, status) => void marks.push(`${n}:${status}`),
    requeue: async (numbers) => void marks.push(`${numbers.join(',')}:queued`),
  };
  const tell = (text: string) => {
    told.push(text);
    return opts.tell?.(text) ?? true;
  };
  const failed = vi.fn();
  const inbox = new Inbox<Message>({ store, write: opts.write ?? (async (m) => m.text), tell, failed });

  return { inbox, marks, told, failed, queue };
}

describe('the messages written while ronin answers', () => {
  it('stay in the queue while no answer takes them', async () => {
    // Arrange
    const { inbox, told, queue } = made([{ n: 1, text: 'Hola' }]);

    // Act
    await inbox.relay();

    // Assert
    expect(told).toEqual([]);
    expect(queue).toHaveLength(1);
  });

  it('reach the answer under way, and say which ones it read', async () => {
    // Arrange
    const { inbox, marks, told, queue } = made([{ n: 1, text: 'Primero' }]);
    inbox.listen(true);

    // Act
    await inbox.relay();
    inbox.heard();
    queue.push({ n: 2, text: 'Segundo' });
    await inbox.relay();
    const closed = await inbox.close(true);

    // Assert
    expect(told).toEqual(['Primero', 'Segundo']);
    expect(marks).toEqual(['1:told', '1:taken', '2:told']);
    expect(closed.read.map((m) => m.n)).toEqual([1]);
    expect(closed.unread.map((m) => m.n)).toEqual([2]);
  });

  it('count as read when the agent left nothing unread, and are told once', async () => {
    // Arrange
    const { inbox } = made([{ n: 1, text: 'Hola' }]);
    inbox.listen(true);
    await inbox.relay();

    // Act
    const first = await inbox.close(false);
    const second = await inbox.close(false);

    // Assert
    expect(first.read.map((m) => m.n)).toEqual([1]);
    expect(second).toEqual({ read: [], unread: [] });
  });

  it('go back to the queue when the agent can not take them, or the answer ended meanwhile', async () => {
    // Arrange
    const refused = made([{ n: 1, text: 'Hola' }], { tell: () => false });
    refused.inbox.listen(true);
    const late = made([{ n: 2, text: 'Tarde' }], {
      write: async (m) => {
        late.inbox.listen(false);
        return m.text;
      },
    });
    late.inbox.listen(true);

    // Act
    await refused.inbox.relay();
    await late.inbox.relay();

    // Assert
    expect(refused.marks).toEqual(['1:queued']);
    expect(late.marks).toEqual(['2:queued']);
    expect(late.told).toEqual([]);
  });

  it('keep going after one fails', async () => {
    // Arrange
    let broken = true;
    const { inbox, told, failed, queue } = made([{ n: 1, text: 'Uno' }], {
      write: async (m) => {
        if (broken) throw new Error('sin disco');
        return m.text;
      },
    });
    inbox.listen(true);

    // Act
    await inbox.relay();
    broken = false;
    queue.push({ n: 2, text: 'Dos' });
    await inbox.relay();

    // Assert
    expect(failed).toHaveBeenCalledOnce();
    expect(told).toEqual(['Dos']);
  });
});
