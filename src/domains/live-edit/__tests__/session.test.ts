import { describe, expect, it, vi } from 'vitest';
import type { TurnResult } from '@platform/agents/live-claude.js';
import { LiveRefused, LiveSession, prompt, type LiveAgent, type LiveOps } from '../session.js';
import type { LiveFile } from '../store.js';

// An agent that answers each request when told to, and a checkout of
// photos: each request writes one file.
function fake() {
  let pending: ((r: TurnResult) => void) | null = null;
  let steps: ((line: string) => void) | null = null;
  let edit: ((path: string) => void) | null = null;
  const asked: string[] = [];
  const agent: LiveAgent = {
    get busy() {
      return pending !== null;
    },
    ask(text, onStep, onEdit) {
      asked.push(text);
      steps = onStep;
      edit = onEdit ?? null;
      return new Promise((resolve) => {
        pending = resolve;
      });
    },
    interrupt: vi.fn(() => {
      pending?.({ ok: false, reply: '', costUsd: 0.01, durationMs: 5, interrupted: true });
      pending = null;
    }),
  };
  let tree = 't0';
  let count = 0;
  const finish = vi.fn(async () => 'abc1234');
  const keep = vi.fn(async () => ({ branch: 'ronin/128/fix-vivo', sha: 'kept123' }));
  const discard = vi.fn(async () => {
    tree = 't0';
  });
  const ops: LiveOps = {
    snapshot: async () => tree,
    restore: vi.fn(async (t: string) => {
      tree = t;
    }),
    pendingFiles: async (t, touched) =>
      t === 't0' ? [] : [...touched].map(([path, requests]): LiveFile => ({ path, status: 'modified', additions: 1, deletions: 1, patch: '', requests })),
    discard,
    finish,
    keep,
  };
  const answer = async (reply = 'Listo: cambié el color.', cost = 0.02) => {
    tree = `t${++count}`;
    steps?.('Editó src/app.css');
    edit?.(`file-${tree}.css`);
    pending?.({ ok: true, reply, costUsd: cost, durationMs: 1000, interrupted: false });
    pending = null;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const session = new LiveSession({
    id: 's1',
    prNumber: 128,
    owner: 'ana-dev',
    branch: 'ronin/128/fix',
    base: 'a41c9e2',
    lastCommit: { subject: 'Filtro por fecha', author: 'ronin' },
    filesUrl: null,
    change: { one: 'pull request', the: 'el pull request' },
    intro: 'Usa la skill ronin:live-edit.',
    db: null,
    agent,
    ops,
  });

  return { session, agent, ops, asked, answer, finish, discard, keep };
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a live session', () => {
  it('runs a request, shows its steps and leaves its file pending', async () => {
    const f = fake();

    await f.session.ask({ text: 'El botón con el color de marca', pick: { label: '<button> «Filtrar»' }, page: '/pedidos' });
    await idle();
    expect(f.session.view('owner').working?.n).toBe(1);
    await f.answer();

    const view = f.session.view('owner');
    expect(view.working).toBeNull();
    expect(view.requests[0]).toMatchObject({ n: 1, status: 'done', steps: ['Editó src/app.css'], reply: 'Listo: cambié el color.' });
    expect(view.files).toEqual([{ path: 'file-t1.css', status: 'modified', additions: 1, deletions: 1, requests: [1] }]);
    expect(f.asked[0]).toMatch(/^Usa la skill ronin:live-edit\.\n\nRequest: El botón con el color de marca/);
    expect(f.asked[0]).toContain('<button> «Filtrar»');
  });

  it('refuses a second request while one is running', async () => {
    const f = fake();
    await f.session.ask({ text: 'Uno' });
    await idle();

    await expect(f.session.ask({ text: 'Dos' })).rejects.toBeInstanceOf(LiveRefused);
  });

  it('stops a request and keeps the session open', async () => {
    const f = fake();
    await f.session.ask({ text: 'Una columna nueva' });
    await idle();

    f.session.stop();
    await idle();
    await idle();

    expect(f.agent.interrupt).toHaveBeenCalled();
    expect(f.session.view('owner').requests[0]!.status).toBe('stopped');
    expect(f.session.open).toBe(true);
  });

  it('undoes the last request: back to the photo before it', async () => {
    const f = fake();
    await f.session.ask({ text: 'Uno' });
    await idle();
    await f.answer();
    await f.session.ask({ text: 'Dos' });
    await idle();
    await f.answer();

    await f.session.undo();

    expect(f.ops.restore).toHaveBeenCalledWith('t1', ['file-t2.css']);
    const view = f.session.view('owner');
    expect(view.requests.map((r) => r.status)).toEqual(['done', 'undone']);
    expect(view.files.map((x) => x.requests)).toEqual([[1]]);
  });

  it('tells the agent, with the next request, what the person undid', async () => {
    const f = fake();
    await f.session.ask({ text: 'Fondo naranja' });
    await idle();
    await f.answer();
    await f.session.undo();

    await f.session.ask({ text: 'Más aire' });
    await idle();

    expect(f.asked[1]).toMatch(/undid your changes for these earlier requests[^]*- Fondo naranja\n\nRequest: Más aire/);
  });

  it('finishes with a commit and ends', async () => {
    const f = fake();
    const ended = vi.fn();
    f.session.onEnd(ended);
    await f.session.ask({ text: 'Uno' });
    await idle();
    await f.answer();

    await f.session.finish({ message: 'Ajustes', amend: false });

    expect(f.finish).toHaveBeenCalledWith({ message: 'Ajustes', amend: false, head: 'a41c9e2', paths: ['file-t1.css'] });
    expect(f.session.view('owner').ended).toEqual({ outcome: 'committed', sha: 'abc1234' });
    expect(ended).toHaveBeenCalledWith('committed');
  });

  it('finishes on top of a commit pushed during the session', async () => {
    const f = fake();
    await f.session.ask({ text: 'Uno' });
    await idle();
    await f.answer();

    f.session.headMoved('d07b3f1aa', 'Valida las fechas');
    await f.session.finish({ message: 'Ajustes', amend: false });

    expect(f.finish).toHaveBeenCalledWith({ message: 'Ajustes', amend: false, head: 'd07b3f1aa', paths: ['file-t1.css'] });
    expect(f.session.view('owner').notices[0]!.kind).toBe('commit');
  });

  it('stays open when finishing fails, and says why', async () => {
    const f = fake();
    f.finish.mockRejectedValueOnce(new Error('git push: rejected'));
    await f.session.ask({ text: 'Uno' });
    await idle();
    await f.answer();

    await expect(f.session.finish({ message: 'Ajustes', amend: true })).rejects.toThrow(/no se pudo subir el commit/);

    expect(f.session.open).toBe(true);
  });

  it('just ends when nothing is pending', async () => {
    const f = fake();

    await f.session.finish({ message: '', amend: false });

    expect(f.finish).not.toHaveBeenCalled();
    expect(f.session.view('owner').ended).toEqual({ outcome: 'empty' });
  });

  it('discards back to the PR head', async () => {
    const f = fake();
    await f.session.ask({ text: 'Uno' });
    await idle();
    await f.answer();

    await f.session.discard();

    expect(f.discard).toHaveBeenCalledWith(['file-t1.css']);
    expect(f.session.view('viewer')).toMatchObject({ status: 'closed', ended: { outcome: 'discarded' }, files: [] });
  });
});

describe('a live session without activity', () => {
  const MIN = 60_000;

  it('warns after a while without its owner, and the owner being there takes it back', async () => {
    const f = fake();
    const t0 = Date.now();

    await f.session.checkIdle(t0 + 50 * MIN, 50 * MIN, 60 * MIN);
    expect(Date.parse(f.session.view('owner').closingAt!)).toBeGreaterThanOrEqual(t0 + 60 * MIN - 1000);
    f.session.touch(t0 + 51 * MIN);

    expect(f.session.view('owner').closingAt).toBeNull();
    expect(f.session.open).toBe(true);
  });

  it('closes at the hour, keeping what is pending on a branch apart', async () => {
    const f = fake();
    await f.session.ask({ text: 'Fondo naranja' });
    await idle();
    await f.answer();

    await f.session.checkIdle(Date.now() + 61 * MIN, 50 * MIN, 60 * MIN);

    expect(f.keep).toHaveBeenCalledWith({ paths: ['file-t1.css'], message: 'Cambios sin guardar de la sesión en vivo de ana-dev\n\n- Fondo naranja' });
    expect(f.session.view('owner').ended).toEqual({ outcome: 'kept', branch: 'ronin/128/fix-vivo', sha: 'kept123', reason: 'idle' });
  });

  it('does not count a request going on as idle', async () => {
    const f = fake();
    await f.session.ask({ text: 'Una columna nueva' });
    await idle();

    await f.session.checkIdle(Date.now() + 61 * MIN, 50 * MIN, 60 * MIN);

    expect(f.session.open).toBe(true);
    expect(f.keep).not.toHaveBeenCalled();
  });

  it('closes by an administrator, with nothing to keep when nothing is pending', async () => {
    const f = fake();

    await f.session.keep('closed', 'admin-dev');

    expect(f.keep).not.toHaveBeenCalled();
    expect(f.session.view('owner').ended).toEqual({ outcome: 'empty', reason: 'closed', by: 'admin-dev' });
  });

  it('takes up what an earlier session kept as pending from the start', async () => {
    const f = fake();
    const carried = new LiveSession({ ...(f.session as unknown as { init: ConstructorParameters<typeof LiveSession>[0] }).init, carried: ['src/app.css'] });

    await carried.start();

    expect(carried.view('owner').notices[0]!.text).toBe('Se retomó un archivo sin guardar de la sesión anterior.');
  });
});

describe('prompt', () => {
  it('gives the agent the request, the page and the element as data', () => {
    expect(
      prompt({
        text: ' Más aire ',
        page: '/pedidos',
        pick: { label: '<div>', selector: '.filtros', component: 'FiltroFecha', file: 'src/FiltroFecha.tsx:31' },
      }),
    ).toBe(
      [
        'Request: Más aire',
        'Page the person is on: /pedidos',
        'Element the person pointed at:',
        '- <div>',
        '- selector: .filtros',
        '- component: FiltroFecha',
        '- source: src/FiltroFecha.tsx:31',
      ].join('\n'),
    );
  });
});
