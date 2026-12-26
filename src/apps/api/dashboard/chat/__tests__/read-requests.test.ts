import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// What people asked for, read from the team's chat (#1467). Invented data.

const REPO = 'northwind/shoppingcart';
const kept = vi.hoisted(() => ({ all: [] as Array<Record<string, any>> }));

vi.mock('@domains/portal/requests.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/portal/requests.js')>()),
  listRequests: async () => kept.all.filter((r) => !r.talk),
  getRequest: async (n: number) => kept.all.find((r) => r.number === n),
}));
vi.mock('@domains/access/accounts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/accounts.js')>()),
  getUser: async () => ({ name: 'Laura' }),
}));

const { readRequests, REQUEST_NOT_SEEN } = await import('../actions/read-requests.js');

const person = { access: { admin: false, repos: [{ repo: REPO }] }, session: { login: 'persona' } } as unknown as Person;
const request = (number: number, over = {}) => ({
  number,
  title: `Pedido ${number}`,
  repo: REPO,
  app: 'backoffice',
  status: 'big',
  userId: 'u',
  createdAt: '2026-12-20T10:00:00Z',
  messages: [{ id: 1, from: 'person', text: 'Un filtro', images: [], at: '' }],
  ...over,
});

beforeEach(() => {
  kept.all = [request(1), request(2, { repo: 'contoso/payroll' }), request(3), request(4, { talk: true })];
});

describe('read.requests', () => {
  it('lists those of the repositories they see, newest first, with their link', async () => {
    const read = (await readRequests(person)) as { result: { total: number; requests: Array<Record<string, unknown>> } };

    expect(read.result.total).toBe(2);
    expect(read.result.requests.map((r) => r.request)).toEqual(['P-3', 'P-1']);
    expect(read.result.requests[0]).toMatchObject({ link: '/pedidos/3', by: 'Laura', asked: 'Un filtro' });
  });

  it('reads one with its conversation, and not one they do not see nor what is only a conversation', async () => {
    const one = await readRequests(person, 'P-1');
    const [hidden, talk, missing] = await Promise.all(['P-2', 'P-4', 'P-9'].map((ref) => readRequests(person, ref)));

    expect(one).toMatchObject({ result: { request: 'P-1', conversation: 'Persona: Un filtro' } });
    expect([hidden, talk, missing]).toEqual([{ why: REQUEST_NOT_SEEN }, { why: REQUEST_NOT_SEEN }, { why: REQUEST_NOT_SEEN }]);
  });
});
