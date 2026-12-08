import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangesView, PrChange } from '@domains/review/companion/types.js';

// The chat over a preview on the PR's companion (#898, parts 6b and 6c),
// with the companion's store in memory: what it asks, as whom, what it
// shows to each, and ending with the preview.
// Invented data.

const store = { view: { changes: [], actions: [], owner: null, keepsAt: null } as ChangesView };
vi.mock('@domains/review/companion/changes-store.js', () => {
  class ChangeRefused extends Error {}
  return {
    ChangeRefused,
    askChange: vi.fn(async () => ({})),
    askChangeAction: vi.fn(async () => ({})),
    listChanges: vi.fn(async () => store.view),
  };
});
vi.mock('@domains/review/companion/launch.js', () => ({ ensureCompanion: vi.fn(async () => {}) }));
vi.mock('@domains/review/companion/store.js', () => ({ stampCompanion: vi.fn(async () => {}) }));

const { ChatRelay, LiveRefused } = await import('../relay.js');
const changes = await import('@domains/review/companion/changes-store.js');
const { ensureCompanion } = await import('@domains/review/companion/launch.js');

const change = (over: Partial<PrChange>): PrChange =>
  ({
    id: '1',
    request: 'El botón en naranja',
    status: 'done',
    reply: 'Listo.',
    subject: 'Botón naranja',
    files: ['web/app.css'],
    error: null,
    page: null,
    pick: null,
    askedBy: 'ana-dev',
    askedAt: '2026-12-08T10:00:00Z',
    ...over,
  }) as PrChange;

const ANA = { login: 'ana-dev', role: 'owner' as const };

const relay = () =>
  new ChatRelay({
    id: 's1',
    repo: 'northwind/shoppingcart',
    prNumber: 12,
    branch: 'feature',
    head: 'aaa1111',
    lastCommit: { subject: 'Ficha', author: 'ana-dev' },
    filesUrl: null,
    change: { one: 'pull request', the: 'el pull request' },
    db: {} as never,
  });

describe('the chat over a preview, on the companion', () => {
  let chat: InstanceType<typeof ChatRelay>;
  beforeEach(() => {
    store.view = { changes: [], actions: [], owner: null, keepsAt: null };
    vi.clearAllMocks();
    chat = relay();
  });
  afterEach(() => chat.stopTimers());

  it('asks the companion for the change, with the page and the element, and wakes it up', async () => {
    // Arrange
    await chat.start();

    // Act
    await chat.ask({ text: ' El botón en naranja ', pick: { label: '<button> «Pagar»' } as never, page: '/carrito' }, 'ana-dev');

    // Assert
    expect(changes.askChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        repo: 'northwind/shoppingcart',
        pr: 12,
        request: 'El botón en naranja',
        page: '/carrito',
        pick: { label: '<button> «Pagar»' },
      }),
      'ana-dev',
    );
    expect(ensureCompanion).toHaveBeenCalledWith(expect.anything(), { repo: 'northwind/shoppingcart', pr: 12 });
  });

  it('shows only the round since the last changes sent, and who else holds them', async () => {
    // Arrange
    store.view = {
      changes: [change({ id: '1', status: 'sent' }), change({ id: '2', request: 'En negrita' }), change({ id: '3', request: 'Más grande', status: 'working' })],
      actions: [{ action: 'send', status: 'done', result: 'abc1234def', askedAt: '2026-12-08T09:00:00Z' } as never],
      owner: 'luis-dev',
      keepsAt: null,
    };
    await chat.start();

    // Act
    const view = chat.view(ANA);
    const luis = chat.view({ login: 'Luis-Dev', role: 'owner' });

    // Assert
    expect(view.requests.map((r) => [r.text, r.status])).toEqual([
      ['En negrita', 'done'],
      ['Más grande', 'working'],
    ]);
    expect(view.working?.n).toBe(2);
    expect(view.files).toEqual([{ path: 'web/app.css', status: 'modified', additions: 0, deletions: 0, requests: [1] }]);
    expect(view.notices).toEqual([]);
    expect(view.heldBy).toBe('luis-dev');
    expect(luis.heldBy).toBeNull();
  });

  it('refuses a request while the last one is going, and sends with the message', async () => {
    // Arrange
    store.view = { changes: [change({ status: 'pending' })], actions: [], owner: 'ana-dev', keepsAt: null };
    await chat.start();

    // Act
    const busy = await chat.ask({ text: 'Otro' }, 'ana-dev').catch((e: unknown) => e);
    await chat.finish({ message: 'Botón naranja' }, 'ana-dev');

    // Assert
    expect(busy).toBeInstanceOf(LiveRefused);
    expect(changes.askChangeAction).toHaveBeenCalledWith(expect.anything(), 'northwind/shoppingcart', 12, 'send', 'ana-dev', {
      message: 'Botón naranja',
      squash: true,
    });
  });

  it('ends with the preview, without touching the changes, and takes nothing after', async () => {
    // Arrange
    await chat.start();
    const told = vi.fn();
    chat.onChange(told);

    // Act
    chat.end('La preview se pausó: el chat vuelve con ella.');
    const after = await chat.discard('ana-dev').catch((e: unknown) => e);

    // Assert
    expect(chat.view(ANA)).toMatchObject({ status: 'closed', ended: { outcome: 'closed', message: 'La preview se pausó: el chat vuelve con ella.' } });
    expect(told).toHaveBeenCalledOnce();
    expect(after).toBeInstanceOf(LiveRefused);
    expect(changes.askChangeAction).not.toHaveBeenCalled();
  });
});
