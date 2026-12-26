import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { BodyBudget, readCapped } from './read-body.js';

function request(chunks: string[], headers: Record<string, string> = {}, opts: { hangs?: boolean } = {}) {
  let read = 0;
  const req = {
    headers,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        read++;
        yield Buffer.from(chunk);
      }
      if (opts.hangs) await new Promise(() => {});
    },
  } as unknown as IncomingMessage;

  return { req, read: () => read };
}

describe('readCapped', () => {
  it('reads a body that fits, whole', async () => {
    const { req } = request(['ab', 'cd']);

    expect((await readCapped(req, { max: 4 })).toString()).toBe('abcd');
  });

  it('refuses one that says it is bigger without reading it', async () => {
    const { req, read } = request(['abcde'], { 'content-length': '5' });

    await expect(readCapped(req, { max: 4 })).rejects.toMatchObject({ status: 413 });
    expect(read()).toBe(0);
  });

  it('stops as soon as it goes over, when it did not say its size', async () => {
    const { req, read } = request(['abc', 'def', 'ghi']);

    await expect(readCapped(req, { max: 4 })).rejects.toMatchObject({ status: 413 });
    expect(read()).toBe(2);
  });

  it('gives up on one that takes too long', async () => {
    const { req } = request(['a'], {}, { hangs: true });

    await expect(readCapped(req, { max: 4, timeoutMs: 20 })).rejects.toMatchObject({ status: 408 });
  });

  it('shares a budget between the ones being read, and gives it back', async () => {
    const budget = new BodyBudget(5);
    const slow = readCapped(request(['abc'], {}, { hangs: true }).req, { max: 4, timeoutMs: 30, budget }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 5));

    await expect(readCapped(request(['abc']).req, { max: 4, budget })).rejects.toMatchObject({ status: 503 });
    expect(await slow).toMatchObject({ status: 408 });

    expect((await readCapped(request(['abc']).req, { max: 4, budget })).toString()).toBe('abc');
  });
});
