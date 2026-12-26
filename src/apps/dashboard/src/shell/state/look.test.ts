// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The item open, up to date with its source: on opening it and on coming back to it.
const ID = 'acme/tienda#1';
const calls: string[] = [];
let read = true;
let down = false;
let takes = 0;
let state: DocumentVisibilityState = 'visible';

const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

async function start() {
  vi.resetModules();
  const { S, SNAPSHOT_KEY, queryClient } = await import('./store.js');
  const { isSlowLook, look, watchFocus } = await import('./look.js');
  queryClient.setQueryData(SNAPSHOT_KEY, { items: [{ id: ID, repo: 'acme/tienda', number: 1, kind: 'issue', title: 'El total' }], repos: ['acme/tienda'] });
  Object.assign(S, { booted: true, sel: ID });

  return { S, isSlowLook, look, stop: watchFocus() };
}

const looks = () => calls.filter((c) => c.startsWith('look'));
const details = () => calls.filter((c) => c === 'detail').length;
let stop = () => {};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00Z') });
  calls.length = 0;
  [read, down, state, takes] = [true, false, 'visible', 0];
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/look')) {
      calls.push(`look ${(JSON.parse(init!.body as string) as { why: string }).why}`);
      if (takes) await new Promise((done) => setTimeout(done, takes));
      return down ? new Response('{}', { status: 502 }) : answer({ read });
    }
    if (input.endsWith('/detail')) calls.push('detail');
    return answer(input === '/api/snapshot' ? { items: [{ id: ID, repo: 'acme/tienda', number: 1, kind: 'issue', title: 'El total' }], repos: [] } : {});
  });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('looking at the item open', () => {
  it('asks its source on opening it, and shows what came', async () => {
    const page = await start();
    stop = page.stop;

    await page.look(ID);

    expect(looks()).toEqual(['look open']);
    expect(details()).toBe(2);
  });

  it('reads the page once when there was nothing new', async () => {
    read = false;
    const page = await start();
    stop = page.stop;

    await page.look(ID);

    expect(details()).toBe(1);
  });

  it('asks again on coming back to it, only after a minute, and once for both events', async () => {
    // Arrange
    const page = await start();
    stop = page.stop;
    await page.look(ID);

    // Act
    vi.advanceTimersByTime(30_000);
    window.dispatchEvent(new Event('focus'));
    const soon = looks().length;
    vi.advanceTimersByTime(31_000);
    state = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    const hidden = looks().length;
    state = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(10);

    // Assert
    expect([soon, hidden]).toEqual([1, 1]);
    expect(looks()).toEqual(['look open', 'look focus']);
  });

  it('asks again at once after a look that failed', async () => {
    const page = await start();
    stop = page.stop;
    down = true;
    await page.look(ID);
    down = false;

    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(10);

    expect(looks()).toEqual(['look open', 'look open']);
  });

  it('shows its page meanwhile, and says it is slow only past two seconds', async () => {
    // Arrange
    takes = 5_000;
    const page = await start();
    stop = page.stop;

    // Act
    const looking = page.look(ID);
    await vi.advanceTimersByTimeAsync(1_900);
    const early = [details(), page.isSlowLook(ID)];
    await vi.advanceTimersByTimeAsync(200);
    const late = page.isSlowLook(ID);
    await vi.advanceTimersByTimeAsync(3_000);
    await looking;

    // Assert
    expect([early, late]).toEqual([[1, false], true]);
    expect([details(), page.isSlowLook(ID)]).toEqual([2, false]);
  });

  it('asks for nothing without an item open or a session', async () => {
    const page = await start();
    stop = page.stop;
    page.S.login = { why: null };
    window.dispatchEvent(new Event('focus'));
    Object.assign(page.S, { login: null, sel: null });
    window.dispatchEvent(new Event('focus'));

    expect(calls).toEqual([]);
  });
});
