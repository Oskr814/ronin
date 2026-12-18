import { beforeEach, describe, expect, it, vi } from 'vitest';

// What was asked of a PR's companion about some lines is read, as it was,
// but nothing more is asked there: those questions go to the chat (#959).
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('../service.js', () => ({ prOfItem: async () => ({ entry: { productRepo: 'northwind/shoppingcart' }, prNumber: 27 }) }));
const SAVED = [{ id: '1', path: 'src/cart.ts', question: '¿Por qué 40?', answer: 'Es el tope.', status: 'answered' }];
const store = vi.hoisted(() => ({ listPrQuestions: vi.fn(async () => SAVED), stampCompanion: vi.fn(async () => {}) }));
vi.mock('@domains/review/companion/store.js', () => ({ ...store, MAX_PR_QUOTE: 2000 }));
const launch = vi.hoisted(() => ({ ensureCompanion: vi.fn(async () => 'launched'), keepCompanion: vi.fn(async () => {}) }));
vi.mock('@domains/review/companion/launch.js', () => launch);
const askChange = vi.hoisted(() => vi.fn(async () => ({ id: '9' })));
vi.mock('@domains/review/companion/changes-store.js', () => ({
  askChange,
  askChangeAction: vi.fn(),
  listChanges: vi.fn(),
  ChangeRefused: class extends Error {},
  MAX_CHANGE_REQUEST: 2000,
}));

const { companionRoutes } = await import('../routes/companion.js');

const ENV = { session: { login: 'persona', token: 't' }, access: { admin: true, repos: [] }, incoming: {} as never, outgoing: {} as never };
const at = (path: string) => `/${encodeURIComponent('northwind/shoppingcart#27')}${path}`;
const send = (path: string, method: string, given?: object) =>
  companionRoutes().request(at(path), given ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(given) } : { method }, ENV);

beforeEach(() => vi.clearAllMocks());

describe("the questions to a PR's companion, after the chat took them (#959)", () => {
  it('still reads the saved ones, without launching the companion for them', async () => {
    // Act
    const res = await send('/files/questions', 'GET');

    // Assert
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ questions: SAVED });
    expect(launch.keepCompanion).not.toHaveBeenCalled();
  });

  it('takes no new question, reply, resolution or deletion', async () => {
    // Act
    const asked = await send('/files/questions', 'POST', { headSha: 'abc1234', path: 'src/cart.ts', from: 3, to: 3, quote: '', question: '¿Y esto?' });
    const resolved = await send('/files/questions/1/resolve', 'POST', { resolved: true });
    const deleted = await send('/files/questions/1', 'DELETE');

    // Assert
    expect([asked.status, resolved.status, deleted.status]).toEqual([404, 404, 404]);
    expect(store.stampCompanion).not.toHaveBeenCalled();
    expect(launch.ensureCompanion).not.toHaveBeenCalled();
  });

  it('asks a change only with what it asks, no longer from a question', async () => {
    // Act
    const fromQuestion = await send('/changes', 'POST', { headSha: 'abc1234', questionId: '1' });
    const asked = await send('/changes', 'POST', { headSha: 'abc1234', path: 'src/cart.ts', from: 3, to: 4, quote: 'x', request: 'Que sea 50' });

    // Assert
    expect(fromQuestion.status).toBe(400);
    expect(asked.status).toBe(200);
    expect(askChange).toHaveBeenCalledTimes(1);
    expect(askChange).toHaveBeenCalledWith(
      {},
      { repo: 'northwind/shoppingcart', pr: 27, headSha: 'abc1234', path: 'src/cart.ts', from: 3, to: 4, quote: 'x', request: 'Que sea 50' },
      'persona',
    );
  });
});
