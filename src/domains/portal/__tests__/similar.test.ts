import { describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import { getDb } from '@platform/db/db.js';
import { applyResult, parsePortalResult } from '../classify.js';
import { createRequest, getRequest, listRequests, listRequestsOf, listWithTalks, startedToday, updateRequest, workingNow } from '../requests.js';
import { answerSimilar, asksIfSame, existingLine, existingOf, followRequest, onlyExisting, saidNoneIsIt, type ExistingRequest } from '../similar.js';
import type { PortalApp } from '../types.js';

// What's written in the dashboard's chat (#1467): a conversation until
// something is asked, and the requests that exist already. Invented data.

useTestDb(['portal_requests', 'portal_users', 'requests']);
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

const REPO = 'northwind/shoppingcart';
const APPS: PortalApp[] = [{ repo: REPO, org: 'Northwind', app: 'backoffice', name: 'Backoffice' }];
const launch = vi.fn(async () => {});

const written = (over: Partial<Parameters<typeof createRequest>[0]> = {}) =>
  createRequest({ userId: 'u1', repo: REPO, app: 'backoffice', text: 'Un filtro de facturas', images: [], inDashboard: true, ...over });
const result = (over: Record<string, unknown>) =>
  parsePortalResult(JSON.stringify({ mensaje: 'Hay pedidos parecidos:', titulo: 'Filtro de facturas', ...over }), 0);
const existing = (number: number, over: Partial<ExistingRequest> = {}): ExistingRequest => ({
  number,
  title: `Pedido ${number}`,
  app: 'backoffice',
  mine: false,
  status: 'big',
  asked: 'Un filtro',
  createdAt: '2026-12-20T10:00:00.000Z',
  ...over,
});

describe('what is written in the chat', () => {
  it('is no request while it is only a question', async () => {
    const { number } = await written({ text: '¿Dónde veo las facturas?' });
    await updateRequest(number, (r) => applyResult(r, result({ accion: 'responder', mensaje: 'En Facturas.' })));

    expect(await getRequest(number)).toMatchObject({ talk: true, status: 'answered' });
    expect(await listRequests()).toHaveLength(0);
    expect(await listRequestsOf('u1')).toHaveLength(0);
    expect(await startedToday('u1')).toBe(0);
    expect(await getDb().selectFrom('requests').select('id').execute()).toHaveLength(0);
  });

  it('is read by the worker, and counts among what is worked at once', async () => {
    await written();

    expect(await listWithTalks()).toHaveLength(1);
    expect(await workingNow('u1')).toBe(1);
  });

  it.each([
    ['grande', { motivo: 'm' }],
    ['menor', { propuesta: 'p', prototipo: false }],
    ['error', { pasos: 'p' }],
    ['preguntar', {}],
  ])('is a request once it is read as «%s», with its title', async (accion, over) => {
    const { number } = await written();
    await updateRequest(number, (r) => applyResult(r, result({ accion: 'responder', titulo: 'La pregunta' })));

    await updateRequest(number, (r) => applyResult(r, result({ accion, ...over })));

    expect(await listRequests()).toMatchObject([{ number, title: 'Filtro de facturas' }]);
    expect(await startedToday('u1')).toBe(1);
  });

  it('is a request from the start in the portal', async () => {
    const { number } = await createRequest({ userId: 'u1', repo: REPO, app: 'backoffice', text: 'x', images: [] });

    expect((await listRequests()).map((r) => r.number)).toEqual([number]);
  });
});

describe('the requests that already exist', () => {
  it('are those of the applications they can ask in, from anyone, without the cancelled nor what is only a conversation', async () => {
    const other = await createRequest({ userId: 'u2', repo: REPO, app: 'backoffice', text: 'De otra persona', images: [] });
    const mine = await createRequest({ userId: 'u1', repo: REPO, app: 'backoffice', text: 'Mío', images: [] });
    await createRequest({ userId: 'u2', repo: REPO, app: 'webapp', text: 'De otra aplicación', images: [] });
    const gone = await createRequest({ userId: 'u2', repo: REPO, app: 'backoffice', text: 'Cancelado', images: [] });
    await updateRequest(gone.number, (r) => void (r.status = 'cancelled'));
    const talk = await written({ userId: 'u2' });

    const found = existingOf([...(await listRequests()), (await getRequest(talk.number))!], APPS, { userId: 'u1' });

    expect(found.map((r) => [r.number, r.mine])).toEqual([
      [mine.number, true],
      [other.number, false],
    ]);
  });

  it('go fenced to the run, which is told when they already said it is none', () => {
    const line = existingLine([existing(4)], true);

    expect(line).toContain('- P-4 · backoffice · big · 2026-12-20 · de otra persona · Pedido 4 · Un filtro');
    expect(line).toContain('no elijas «existe»');
    expect(existingLine([], false)).toBe('');
  });

  it('are named only when ronin was told of them', async () => {
    const { number } = await written();

    await updateRequest(number, (r) => applyResult(r, result({ accion: 'existe', parecidos: ['P-4', 99, 4] }), new Date(), [existing(4)]));

    const r = (await getRequest(number))!;
    expect(r.messages.at(-1)!.similar).toEqual([{ number: 4, title: 'Pedido 4' }]);
    expect(r).toMatchObject({ status: 'asking', talk: true });
    expect(asksIfSame(r)).toBe(true);
  });

  it('do not hold what has none to show, nor what they said is none of them: the team sees it', async () => {
    const fresh = await written();
    const answered = {
      ...fresh,
      messages: [...fresh.messages, { id: 2, from: 'ronin' as const, text: '', images: [], at: '', similar: [] }, fresh.messages[0]!],
    };
    const asked = result({ accion: 'existe', parecidos: [4] });

    expect(onlyExisting(asked, fresh, [existing(4)]).accion).toBe('existe');
    expect(onlyExisting(asked, fresh, []).accion).toBe('grande');
    expect(saidNoneIsIt(answered)).toBe(true);
    expect(onlyExisting(asked, answered, [existing(4)]).accion).toBe('grande');
  });
});

describe('saying whether it is one of them', () => {
  const asking = async () => {
    const { number } = await written();
    await updateRequest(number, (r) => applyResult(r, result({ accion: 'existe', parecidos: [4] }), new Date(), [existing(4)]));

    return number;
  };

  it('goes on reading it when it is none', async () => {
    const n = await asking();

    const r = await answerSimilar(n, false, launch);

    expect(r).toMatchObject({ status: 'thinking', talk: true });
    expect(launch).toHaveBeenCalledWith(n);
    expect(saidNoneIsIt(r)).toBe(true);
  });

  it('opens nothing when it is, and is answered only once', async () => {
    const n = await asking();
    launch.mockClear();

    const r = await answerSimilar(n, true, launch);

    expect(r.status).toBe('answered');
    expect(launch).not.toHaveBeenCalled();
    expect(await listRequests()).toHaveLength(0);
    await expect(answerSimilar(n, false, launch)).rejects.toThrow('no espera esa respuesta');
  });
});

describe('hearing when it is there', () => {
  it('is asked once, taken back, and refused for what will not be', async () => {
    const { number } = await createRequest({ userId: 'u2', repo: REPO, app: 'backoffice', text: 'x', images: [] });

    await followRequest(number, 'u1', true);
    const twice = await followRequest(number, 'u1', true);
    const back = await followRequest(number, 'u1', false);
    await updateRequest(number, (r) => void (r.status = 'declined'));

    expect(twice.followers).toEqual(['u1']);
    expect(back.followers).toEqual([]);
    await expect(followRequest(number, 'u1', true)).rejects.toThrow('ya terminó');
  });
});
