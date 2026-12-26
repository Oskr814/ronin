import { access } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runStarted } from '@platform/agents/runs-store.js';
import { getDb } from '@platform/db/db.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { stopRequest, withdrawMessage } from '../asker-chat.js';
import { plainStep } from '../doing.js';
import { waitingSince } from '../expire.js';
import {
  addPersonMessage,
  addRoninMessage,
  createRequest,
  getRequest,
  HOLD_MS,
  listRequests,
  requestImagePath,
  startedToday,
  takeBack,
  updateRequest,
  updateUnlessClosed,
} from '../requests.js';
import { inTurn, onceHeld } from '../turn.js';
import { currentTurn, superseded } from '../turn-context.js';
import type { PortalRequest, RequestStatus } from '../types.js';

// Writing while ronin is at a request, stopping it and taking a message
// back, in the dashboard (#1467). Invented data.

useTestDb(['portal_requests', 'portal_users', 'runs']);
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

const launch = vi.fn(async () => {});
const png = { ext: 'png' as const, data: Buffer.from('x') };
const verdict = (proposal: string): NonNullable<PortalRequest['verdict']> => ({ kind: 'minor', proposal, instruction: proposal, summary: 's', at: '' });
const now = async (n: number) => (await getRequest(n))!;

async function asked(status: RequestStatus = 'thinking', over: Partial<PortalRequest> = {}, inDashboard = true): Promise<number> {
  const { number } = await createRequest({
    userId: 'u1',
    repo: 'northwind/shoppingcart',
    app: 'backoffice',
    text: 'Un filtro',
    images: [],
    ...(inDashboard ? { inDashboard: true as const } : {}),
  });
  await updateRequest(number, (r) => {
    Object.assign(r, { status, ...over });
  });

  return number;
}

beforeEach(() => launch.mockClear());

describe('writing while it is at the request', () => {
  it.each(['thinking', 'minor', 'reproducing'] as const)('is taken in the dashboard, and has it read again (%s)', async (status) => {
    const n = await asked(status);

    const r = await addPersonMessage(n, 'Y por fecha', []);

    expect(r).toMatchObject({ status: 'thinking', turn: 1, held: { message: 2, before: status } });
  });

  it('is still refused in the portal', async () => {
    const n = await asked('thinking', {}, false);

    await expect(addPersonMessage(n, 'Y por fecha', [])).rejects.toThrow('no espera una respuesta');
  });
});

describe('stopping it', () => {
  it('leaves the request waiting for what they write, from that moment', async () => {
    const n = await asked();
    const at = new Date('2026-12-26T10:00:00Z');

    const r = await stopRequest(n, at);

    expect(r).toMatchObject({ status: 'asking', turn: 1 });
    expect(r.messages.at(-1)).toMatchObject({ from: 'person', stopped: true });
    expect(waitingSince(r)).toEqual(at);
  });

  it('puts the prototype on screen back to be decided on', async () => {
    const n = await asked('minor', {
      verdict: verdict('En rojo'),
      prototypes: [{ round: 1, summary: '', html: '1.html', version: 1, messageId: 2, at: '', proposed: { verdict: verdict('Un filtro') } }],
    });

    const r = await stopRequest(n);

    expect(r.status).toBe('proposed');
    expect(r.verdict?.proposal).toBe('Un filtro');
  });

  it('is refused once it ended, and in the portal', async () => {
    const ended = await asked('asking');
    const portal = await asked('thinking', {}, false);

    await expect(stopRequest(ended)).rejects.toThrow('Ya terminó');
    await expect(stopRequest(portal)).rejects.toThrow('Ya terminó');
  });
});

describe('taking back the message just sent', () => {
  it('leaves the request as it was, without its images, and the next never has its name', async () => {
    const n = await asked('asking');
    await addPersonMessage(n, 'Con esta captura', [png]);

    const r = await withdrawMessage(n, 2, launch);
    const next = await addPersonMessage(n, 'Con esta otra', [png]);

    expect(r.status).toBe('asking');
    expect(r.messages).toHaveLength(1);
    await expect(access(requestImagePath(n, '2-1.png'))).rejects.toThrow();
    expect(next.messages.at(-1)!.images).toEqual(['3-1.png']);
    expect(launch).not.toHaveBeenCalled();
  });

  it('sends it back to what it was at', async () => {
    const n = await asked('minor');
    await addPersonMessage(n, 'Espera', []);

    const r = await withdrawMessage(n, 2, launch);

    expect(r).toMatchObject({ status: 'minor', turn: 2 });
    expect(launch).toHaveBeenCalledWith(n);
  });

  it('of the one that opened it, leaves no request: it is in no list and does not count for the day', async () => {
    const n = await asked();

    const r = await withdrawMessage(n, 1, launch);

    expect(r).toMatchObject({ status: 'cancelled', withdrawn: true });
    expect((await listRequests()).some((x) => x.number === n)).toBe(false);
    expect(await startedToday('u1')).toBe(0);
  });

  it('is refused once its moment passed or something came after', async () => {
    const late = await asked();
    const answered = await asked();
    await updateRequest(answered, (r) => void addRoninMessage(r, '¿Cuál?'));

    await expect(withdrawMessage(late, 1, launch, new Date(Date.now() + 10_000))).rejects.toThrow('ya se está leyendo');
    await expect(withdrawMessage(answered, 1, launch)).rejects.toThrow('ya se está leyendo');
  });

  it('is offered only while it can be, and nobody reads the request before', async () => {
    const n = await asked();
    const sent = Date.parse((await now(n)).held!.at);

    const offered = takeBack(await now(n), sent + 1000);
    const over = takeBack(await now(n), sent + HOLD_MS);
    await onceHeld(n);

    expect(offered).toEqual({ message: 1, ms: HOLD_MS - 1000 });
    expect(over).toBeNull();
    expect(Date.now()).toBeGreaterThanOrEqual(sent + HOLD_MS);
  });
});

describe('a turn of ronin', () => {
  it('ends when they stop it: its run is cancelled and it writes nothing', async () => {
    const n = await asked();
    await runStarted(
      getDb(),
      'r-1',
      { repo: 'northwind/shoppingcart', taskType: 'portal-request', label: 'P', account: 'a', worktree: 'w' },
      new Date().toISOString(),
    );

    const wrote = await inTurn(
      n,
      async () => {
        currentTurn()!.run = 'r-1';
        await stopRequest(n);
        while (!superseded()) await sleep(5);
        await sleep(100);

        return updateUnlessClosed(n, (r) => void addRoninMessage(r, 'Tarde'));
      },
      10,
    );

    const run = await getDb().selectFrom('runs').select('cancel_asked_by').where('run_id', '=', 'r-1').executeTakeFirstOrThrow();
    expect(wrote).toBeUndefined();
    expect((await now(n)).messages.some((m) => m.text === 'Tarde')).toBe(false);
    expect(run.cancel_asked_by).toBe('quien lo pidió');
  });

  it('writes nothing even when it ends before it looks', async () => {
    const n = await asked();

    const wrote = await inTurn(
      n,
      async () => {
        await addPersonMessage(n, 'Y por fecha', []);

        return updateUnlessClosed(n, (r) => void addRoninMessage(r, 'Vieja'));
      },
      60_000,
    );

    expect(wrote).toBeUndefined();
  });

  it('is nothing for a request of the portal', async () => {
    const n = await asked('thinking', {}, false);

    const turn = await inTurn(n, async () => currentTurn());

    expect(turn).toBeUndefined();
  });
});

describe('what it is doing', () => {
  it('is said without files or code', () => {
    const lines = [
      'Leyó apps/web/DESIGN.md',
      'Read: src/secret.ts',
      'Miró una imagen',
      'Buscó «token» en src',
      'Escribió .pedido/prototipo.html',
      'Usó algo de x',
    ];

    expect(lines.map(plainStep)).toEqual([
      'Leyó la guía de diseño',
      'Leyó cómo funciona la aplicación',
      'Miró las capturas',
      'Buscó en la aplicación',
      'Armó la página',
      null,
    ]);
  });
});
