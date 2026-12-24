import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatAction } from '@domains/chat/actions/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// Deshacer el último from the chat (#1146): the last change not sent yet, by
// its id, asked of the companion for who owns it. Invented data.

const REPO = 'northwind/shoppingcart';

const h = vi.hoisted(() => ({
  acciones: true,
  pending: [] as Array<{ id: string; subject: string | null; request: string }>,
  ask: vi.fn(async (..._: unknown[]) => ({})),
  ensure: vi.fn(async (..._: unknown[]) => {}),
}));

class ChangeRefused extends Error {}

vi.mock('@domains/access/team.js', () => ({ can: () => h.acciones }));
vi.mock('@domains/review/companion/changes-store.js', () => ({ askChangeAction: h.ask, ChangeRefused, pendingChanges: async () => h.pending }));
vi.mock('@domains/review/companion/launch.js', () => ({ ensureCompanion: h.ensure }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({ prOfItem: async () => ({ entry: { productRepo: 'northwind/shoppingcart' }, prNumber: 27 }) }));
vi.mock('../actions/check.js', () => ({ GONE: 'ya no está', NO_PERMISSION: 'sin permiso' }));

const { runUndo } = await import('../actions/undo.js');

const db = {} as never;
const person = { access: {}, session: { login: 'persona' } } as unknown as Person;
const row = { repo: REPO, item: `${REPO}#27`, askedBy: 'persona', input: {} } as unknown as ChatAction;

describe('changes.undo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.acciones = true;
    h.pending = [
      { id: '1', subject: 'Botón naranja', request: 'naranja' },
      { id: '2', subject: 'Botón azul', request: 'azul' },
    ];
  });

  it('asks the companion for the last one, by its id, and says which', async () => {
    // Act
    const done = await runUndo(db, row, person);

    // Assert
    expect(h.ask).toHaveBeenCalledExactlyOnceWith(db, REPO, 27, 'undo', 'persona', { change: '2' });
    expect(h.ensure).toHaveBeenCalledWith(db, { repo: REPO, pr: 27 });
    expect(done).toMatchObject({ result: { change: 'Botón azul' } });
  });

  it("says why it can't, and starts nothing", async () => {
    // Arrange
    h.ask.mockRejectedValueOnce(new ChangeRefused('los cambios sin enviar son de ana-dev'));

    // Act
    const refused = await runUndo(db, row, person);
    h.acciones = false;
    const stranger = await runUndo(db, row, person);

    // Assert
    expect(refused).toEqual({ why: 'los cambios sin enviar son de ana-dev' });
    expect(stranger).toEqual({ why: 'sin permiso' });
    expect(h.ensure).not.toHaveBeenCalled();
  });
});
