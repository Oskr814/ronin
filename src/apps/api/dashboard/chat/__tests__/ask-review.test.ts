import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { CHAT_ACTIONS } from '@platform/actions/catalog/chat.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// A review asked of someone from the chat (#1146), as who wrote it. Invented data.

const REPO = 'northwind/shoppingcart';

const h = vi.hoisted(() => ({
  acciones: true,
  identity: vi.fn(async (..._: unknown[]) => ({ id: '501', login: 'ana-dev' })),
  code: {} as { requestReview?: ReturnType<typeof vi.fn> },
}));

vi.mock('@domains/access/team.js', () => ({ can: () => h.acciones }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({ code: h.code, change: (n: number) => ({ id: `#${n}` }) }),
  personIdentity: h.identity,
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({ prOfItem: async () => ({ entry: { productRepo: 'northwind/shoppingcart' }, prNumber: 27 }) }));
vi.mock('../actions/check.js', () => ({ GONE: 'ya no está', NO_PERMISSION: 'sin permiso' }));

const { runAskReview } = await import('../actions/ask-review.js');

const person = { access: {}, session: { login: 'persona' } } as unknown as Person;
const row = { repo: REPO, item: `${REPO}#27`, askedBy: 'persona', input: { people: ['luis-qa'] } } as unknown as ChatAction;

describe('pr.ask-review', () => {
  beforeEach(() => {
    h.acciones = true;
    h.code = { requestReview: vi.fn(async () => ['beto-dev', 'luis-qa']) };
  });

  it('asks as the person, and says of whom it waits', async () => {
    // Act
    const done = await runAskReview(row, person);

    // Assert
    expect(h.identity).toHaveBeenCalledWith('persona', expect.anything());
    expect(h.code.requestReview).toHaveBeenCalledExactlyOnceWith({ id: '#27' }, ['luis-qa'], { id: '501', login: 'ana-dev' });
    expect(done).toEqual({ result: { asked: ['luis-qa'], waiting: ['beto-dev', 'luis-qa'] } });
  });

  it('is refused with the reason: who cannot review it, one closed, no permission, or an integration without it', async () => {
    // Arrange
    const refuse = (error: Error) => (h.code = { requestReview: vi.fn(async () => Promise.reject(error)) });

    // Act
    refuse(new IntegrationError('invalid', 'Reviews may only be requested from collaborators.'));
    const stranger = await runAskReview(row, person);
    refuse(new IntegrationError('conflict', 'no está abierto'));
    const closed = await runAskReview(row, person);
    h.code = {};
    const without = await runAskReview(row, person);
    h.acciones = false;
    const denied = await runAskReview(row, person);

    // Assert
    expect(stranger).toEqual({ why: expect.stringContaining('No se pidió a nadie') });
    expect(closed).toEqual({ why: 'El cambio ya no está abierto.' });
    expect(without).toEqual({ why: expect.stringContaining('no permite') });
    expect(denied).toEqual({ why: 'sin permiso' });
  });

  it('takes a user with or without its @, never a name', () => {
    // Act
    const read = (people: unknown) => CHAT_ACTIONS['pr.ask-review'].input.safeParse({ people });

    // Assert
    expect(read(['@ana-dev', 'luis-qa']).data).toEqual({ people: ['ana-dev', 'luis-qa'] });
    expect(read(['Ana Pérez']).success).toBe(false);
    expect(read([]).success).toBe(false);
  });
});
