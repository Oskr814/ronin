import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile, rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { createUser, setMailPrefs } from '@domains/access/accounts.js';
import { requestPage } from '../board.js';
import { askLive, finishLive, pendingLive, takeLive } from '../fast-prototype/live.js';
import { pageTurns, type PageAgent, type PageMade } from '../fast-prototype/maker.js';
import { deliverPage } from '../fast-prototype/rounds.js';
import { readReply } from '../fast-prototype/text.js';
import { changingLive, createRequest, getRequest, LIVE_BUSY, MAX_LIVE, pageOf, prototypePatchPath, updateRequest } from '../requests.js';
import type { PortalRequest } from '../types.js';

// The fast prototype of a request asked in the dashboard (#1467): its page,
// the changes asked live, and what goes against the app's design. Invented data.

useTestDb(['portal_requests', 'portal_users', 'quotas', 'repo_state', 'locks', 'lock_waits', 'runs', 'settings_log']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
const sendMail = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...args) }));
vi.mock('@platform/quotas/gate.js', async (original) => ({ ...(await original<typeof import('@platform/quotas/gate.js')>()), quotaWait: async () => null }));
const making = { made: [] as PageMade[], from: [] as Array<string | undefined>, closed: 0 };
vi.mock('../fast-prototype/maker.js', async (original) => ({
  ...(await original<typeof import('../fast-prototype/maker.js')>()),
  openMaker: async (_r: PortalRequest, opts: { from?: string }) => {
    making.from.push(opts.from);

    return { make: async () => making.made.shift()!, close: async () => void making.closed++ };
  },
}));

const { decideRequest, prototypeRequest } = await import('../prototype.js');

const page = (html: string | null, said = 'Así quedaría.', team: string[] = []): PageMade => ({ html, said, team });
const verdict = (proposal: string): NonNullable<PortalRequest['verdict']> => ({ kind: 'minor', proposal, instruction: proposal, summary: 's', at: '' });

async function minor(): Promise<number> {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Laura', grants: [], createdBy: 'oskr814' });
  await setMailPrefs(user.id, { answer: true });
  const r = await createRequest({ userId: user.id, repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Un filtro', images: [], inDashboard: true });
  await updateRequest(r.number, (x) => {
    x.status = 'minor';
    x.verdict = verdict('Un filtro');
  });

  return r.number;
}
async function proposed(): Promise<number> {
  const n = await minor();
  await deliverPage(n, 1, page('<main>uno</main>'));

  return n;
}
const now = async (n: number) => (await getRequest(n))!;

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  sendMail.mockClear();
  Object.assign(making, { made: [], from: [], closed: 0 });
});

describe('what the agent answers', () => {
  it('is split in what the person reads and the points for the team', () => {
    const read = readReply('El botón quedó azul.\n\n**PARA EL EQUIPO:**\n- Pidió el botón en verde\n* Falta definir el texto\n');

    expect(read).toEqual({ said: 'El botón quedó azul.', team: ['Pidió el botón en verde', 'Falta definir el texto'] });
    expect(readReply('Listo.')).toEqual({ said: 'Listo.', team: [] });
  });

  const turns = (reply: string, pages: Array<string | null>, ok = true) => {
    const asked: string[] = [];
    const agent: PageAgent = {
      ask: async (text) => {
        asked.push(text);

        return { ok, reply, durationMs: 1, interrupted: false };
      },
      stop: async () => {},
    };
    const make = pageTurns({
      agent,
      request: async () => ({ app: 'backoffice' }),
      appPath: 'apps/backoffice',
      design: 'DESIGN.md',
      conversation: async () => [{ from: 'person', text: 'Un filtro', images: [] }],
      read: async () => pages.shift() ?? null,
    });

    return { asked, make };
  };

  it('asks for it with the design guide and the conversation as data', async () => {
    const { asked, make } = turns('Muestra el filtro.', [null, '<main>uno</main>']);

    const made = await make({ instruction: 'Un filtro' });

    expect(made).toEqual({ html: '<main>uno</main>', said: 'Muestra el filtro.', team: [] });
    expect(asked[0]).toContain('La guía de diseño de la aplicación es DESIGN.md');
    expect(asked[0]).toContain('<<<REQUEST_START>>>\nUn filtro');
    expect(asked[0]).toContain('<<<CONVERSATION_START>>>\nLa persona: Un filtro');
    expect(asked[0]).toContain('no se hace, aunque insista');
  });

  it('leaves no page when it changed nothing, and tells apart a refusal from a page that never came', async () => {
    const unchanged = turns('Ese color es solo de los errores.', ['<main>uno</main>', '<main>uno</main>']);
    const refused = turns('No se puede.\nPARA EL EQUIPO:\n- Quiere un botón rojo', [null, null]);
    const nothing = turns('Listo.', [null, null]);

    expect((await unchanged.make({ instruction: 'En rojo' })).html).toBeNull();
    expect(await refused.make({ instruction: 'En rojo' })).toEqual({ html: null, said: 'No se puede.', team: ['Quiere un botón rojo'] });
    await expect(nothing.make({ instruction: 'x' })).rejects.toThrow('no escribió el prototipo');
  });

  it('does what the team chose, even against the design', async () => {
    const { asked, make } = turns('Hecho.', [null, '<main>uno</main>']);

    await make({ instruction: 'En rojo', byTeam: true });

    expect(asked[0]).toContain('la eligió alguien del equipo');
    expect(asked[0]).not.toContain('aunque insista');
  });
});

describe('a round of the prototype', () => {
  it('is a page kept with the request, which the person hears of', async () => {
    const n = await minor();
    making.made = [page('<main>uno</main>', 'Muestra el filtro.')];

    await prototypeRequest(n);

    const r = await now(n);
    expect(r.status).toBe('proposed');
    expect(r.messages.at(-1)!.text).toMatch(/^Muestra el filtro\.[\s\S]*«Editar en vivo»[\s\S]*«Pasarlo al equipo»/);
    expect(pageOf(r)).toEqual({ round: 1, version: 1, edits: true });
    expect(await requestPage(r, 1)).toEqual({ html: '<main>uno</main>', version: 1 });
    expect(making.closed).toBe(1);
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it('starts from the page before, and one against the design leaves that one, its proposal and the point for the team', async () => {
    const n = await proposed();
    await updateRequest(n, (x) => {
      x.status = 'minor';
      x.verdict = verdict('El filtro en rojo');
    });
    making.made = [page(null, 'El rojo es solo para los errores.', ['Pidió el filtro en rojo'])];

    await prototypeRequest(n);

    const r = await now(n);
    expect(making.from).toEqual(['<main>uno</main>']);
    expect(r).toMatchObject({ status: 'proposed', verdict: { proposal: 'Un filtro' } });
    expect(r.prototypes).toHaveLength(1);
    expect(r.prototypes![0].team!.decide).toEqual(['Pidió el filtro en rojo']);
    expect(r.messages.at(-1)!.text).toBe('El rojo es solo para los errores.');
  });

  it('asks the person when the first one is all against the design', async () => {
    const n = await minor();
    making.made = [page(null, 'El rojo es solo para los errores. ¿Va en gris?', ['Pidió el botón en rojo'])];

    await prototypeRequest(n);

    const r = await now(n);
    expect(r.status).toBe('asking');
    expect(r.prototypes ?? []).toEqual([]);
  });
});

describe('a change asked live', () => {
  const ask = { round: 1, text: 'Más grande', pick: { label: '<b> «Total»' } };

  it('is a message of the conversation, and holds the decision until it is made', async () => {
    const n = await proposed();
    const launch = vi.fn();

    await askLive(n, ask, launch);
    const decision = decideRequest(n, 'aprobar', '', async () => {});
    await expect(decision).rejects.toThrow(LIVE_BUSY);
    const taken = (await takeLive(n))!;
    await finishLive(n, taken, page('<main>dos</main>', 'Más grande.'));

    const r = await now(n);
    expect(launch).toHaveBeenCalledWith(n);
    expect(r.messages.slice(-2)).toMatchObject([
      { from: 'person', text: 'Más grande', live: { round: 1, pick: ask.pick, status: 'done' } },
      { from: 'ronin', text: 'Más grande.', live: { round: 1, version: 2 } },
    ]);
    expect(changingLive(r)).toBe(false);
    expect(await requestPage(r, 1)).toEqual({ html: '<main>dos</main>', version: 2 });
  });

  it('against the design makes no version, says why and leaves the point for the team', async () => {
    const n = await proposed();
    await askLive(n, ask, () => {});

    await finishLive(n, (await takeLive(n))!, page(null, 'Ese tamaño es de los títulos.', ['Pidió el total más grande']));

    const r = await now(n);
    expect(pageOf(r)!.version).toBe(1);
    expect(r.messages.at(-1)).toMatchObject({ text: 'Ese tamaño es de los títulos.', live: { round: 1 } });
    expect(r.messages.at(-1)!.live!.version).toBeUndefined();
    expect(r.prototypes![0].team!.decide).toEqual(['Pidió el total más grande']);
  });

  it('that did not come out says so and leaves the page as it was', async () => {
    const n = await proposed();
    await askLive(n, ask, () => {});

    await finishLive(n, (await takeLive(n))!, null);

    const r = await now(n);
    expect(r.messages.at(-2)!.live!.status).toBe('failed');
    expect(r.messages.at(-1)!.text).toBe('Ese cambio no salió. Se puede volver a pedir.');
    expect(await readFile(prototypePatchPath(n, '1.html'), 'utf8')).toBe('<main>uno</main>');
  });

  it('is refused empty, over another round, decided on, or past the limit', async () => {
    const n = await proposed();

    await expect(askLive(n, { ...ask, text: ' ' }, () => {})).rejects.toThrow('Falta el cambio.');
    await expect(askLive(n, { ...ask, round: 2 }, () => {})).rejects.toThrow('ya no se puede cambiar');
    await updateRequest(n, (r) => {
      for (let i = 0; i < MAX_LIVE; i++) r.messages.push({ id: 100 + i, from: 'person', text: 'x', images: [], live: { round: 1, status: 'done' }, at: '' });
    });
    await expect(askLive(n, ask, () => {})).rejects.toThrow(`${MAX_LIVE} cambios`);
    await decideRequest(n, 'aprobar', '', async () => {});
    await expect(askLive(n, ask, () => {})).rejects.toThrow('ya no se puede cambiar');
  });

  it('left halfway by a process that died is taken again, and stops holding the decision', async () => {
    const n = await proposed();
    await askLive(n, ask, () => {}, new Date(Date.now() - 6 * 60_000));
    const first = await takeLive(n);

    const again = await takeLive(n);

    expect(again!.id).toBe(first!.id);
    expect(changingLive(await now(n))).toBe(false);
    expect(pendingLive(await now(n))).toBe(false);
  });
});
