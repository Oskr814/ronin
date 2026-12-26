// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import type { ItemRun } from '@apps/dashboard/src/shell/hooks.js';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from './Item.js';
import { detail, doc, headAction, itemRead, NOW, type ItemRead } from './test-view.js';

// What the right column told of an item and now its own page does (#1078):
// the chips of its head's state, the notices under it, its slices under its
// body and its runs in Corridas.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const show = (read: ItemRead = {}, snap: Partial<Snapshot> = {}) => {
  const shown = itemRead(read);
  return showPage(<Item id={shown.id} />, { shell: testShell(), snap: { ...shown.snap, ...snap }, data: shown.data });
};
const chips = (container: HTMLElement) => [...container.querySelectorAll('.head .chip')].map((c) => c.textContent);
const notices = (container: HTMLElement) => [...container.querySelectorAll('.blockbar')].map((n) => n.textContent);
const facts = (root: Element) =>
  Object.fromEntries([...root.querySelectorAll('dt')].map((dt) => [dt.textContent, (dt.nextElementSibling as HTMLElement).textContent]));

const ended: ItemRun = {
  runId: 'r1',
  repo: 'acme/tienda',
  taskType: 'fix-issue',
  label: '',
  account: 'cuenta-a',
  worktree: '/w/r1',
  model: 'opus',
  effort: 'high',
  level: 'advanced',
  startedAt: iso(11),
  endedAt: iso(1),
  state: 'ok',
  steps: 3,
  durationMs: 600_000,
} as ItemRun;

describe("the chips of the head's state", () => {
  it("doesn't link to GitHub: the item's tab does", () => {
    // Act
    const { container } = show({ doc: 'issue' });

    // Assert
    expect(chips(container)).not.toContain('GitHub ↗');
    expect(screen.getByRole('link', { name: 'Issue #41 ↗' }).getAttribute('href')).toBe('https://github.com/acme/tienda/issues/41');
  });

  it('links a GitHub issue to Linear, with its state and who has it in the dropdown, and its project as a chip, not its cycle', () => {
    const linear = {
      id: 'TND-12',
      url: 'https://linear.app/acme/issue/TND-12',
      state: { name: 'En curso' },
      project: { id: 'p1', name: 'Pagos' },
      cycle: { name: '', number: 7, current: false },
      assignee: 'Ana',
    };

    const { container } = show({ item: { linear } as ItemRead['item'] });
    const link = screen.getByRole('link', { name: 'Linear TND-12 ↗' });
    const before = screen.queryByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Estado en Linear' }));
    const shown = facts(screen.getByRole('dialog', { name: 'Estado en Linear' }));
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(link.getAttribute('href')).toBe(linear.url);
    expect(before).toBeNull();
    expect(shown).toEqual({ Estado: 'En curso', Asignado: 'Ana' });
    expect(chips(container)).toContain('Pagos');
    expect(chips(container).join()).not.toContain('Ciclo');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("leaves a tracker's own issue to its tab, which has its link and its state", () => {
    const work = {
      key: 'APP-30',
      tracker: 'JIRA',
      title: 'El total del carrito',
      body: '',
      url: 'https://example.atlassian.net/browse/APP-30',
      stateName: 'En revisión',
      state: 'OPEN',
      comments: [],
    };

    const { container } = show({ item: { number: undefined, key: 'APP-30' }, detail: detail({ issue: undefined, work } as never), doc: 'issue' });

    expect(chips(container).join()).not.toContain('APP-30');
    expect(screen.getByRole('link', { name: /APP-30 en JIRA ↗/ }).getAttribute('href')).toBe(work.url);
    expect(container.querySelector('.page .meta')?.textContent).toBe('En revisión');
  });

  it('says nothing of a project or a cycle its Linear issue does not have', () => {
    // Arrange
    const linear = { id: 'TND-12', url: 'https://linear.app/acme/issue/TND-12', state: { name: 'En curso' }, project: null, cycle: null };

    // Act
    const { container } = show({ item: { linear } as unknown as ItemRead['item'] });

    // Assert
    expect(chips(container).join()).not.toMatch(/sin proyecto|sin ciclo/);
  });

  it('says how the checks went, with each one in the dropdown', () => {
    const checks = [
      { name: 'test', outcome: 'passed' },
      { name: 'lint', outcome: 'failed' },
    ];

    show({ item: { kind: 'pr', number: 42, pr: { number: 42, author: 'ronin-bot', isDraft: false, reviewDecision: '', checks } } as ItemRead['item'] });
    fireEvent.click(screen.getByTitle('Checks de #42'));
    const rows = [...screen.getByRole('dialog').querySelectorAll('li')].map((li) => li.textContent);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('test');
    expect(rows[1]).toContain('lint');
  });

  it('opens each check that has a web link in another tab, and shows the rest as text', () => {
    const checks = [
      { name: 'test', outcome: 'failed', url: 'https://ci.example.com/jobs/1' },
      { name: 'lint', outcome: 'passed' },
      { name: 'raro', outcome: 'failed', url: 'javascript:alert(1)' },
    ];

    show({ item: { kind: 'pr', number: 42, pr: { number: 42, author: 'ronin-bot', isDraft: false, reviewDecision: '', checks } } as ItemRead['item'] });
    fireEvent.click(screen.getByTitle('Checks de #42'));
    const links = [...screen.getByRole('dialog').querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target')]);

    expect(links).toEqual([['test ↗', 'https://ci.example.com/jobs/1', '_blank']]);
  });

  it('says whether the checks are running', () => {
    // Arrange
    const checks = [{ name: 'test', outcome: 'pending' }];
    const pr = { number: 42, author: 'ronin-bot', isDraft: false, reviewDecision: '', checks };

    // Act
    const { container } = show({ item: { kind: 'pr', number: 42, pr } as ItemRead['item'], runs: [ended] });
    const shown = chips(container);

    // Assert
    expect(shown).toContain('checks corriendo ▾');
  });

  it('leaves the runs that ended well to Corridas', () => {
    // Act
    const { container } = show({ runs: [ended, { ...ended, runId: 'r0', startedAt: iso(80), endedAt: iso(70) }] });
    const shown = container.querySelector('.head .run-l');
    fireEvent.click(screen.getByRole('tab', { name: /^Corridas/ }));

    // Assert
    expect(shown).toBeNull();
    expect(container.querySelectorAll('.hist .hrow')).toHaveLength(2);
  });
});

describe('the notices under the head', () => {
  it('says why it is blocked and what the agent asked, to whoever sees it', () => {
    const block = { at: iso(60), reason: 'Necesito saber cuántas cuotas', excerpt: '¿Tres o seis?', url: 'https://github.com/acme/tienda/issues/41' };

    const { container } = show({ item: { status: 'blocked', block } });

    expect(notices(container)).toEqual(['Bloqueado hace 1h. Necesito saber cuántas cuotas¿Tres o seis?']);
    expect(container.querySelector('.blockbar.calm')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Destrabar' })).toBeNull();
  });

  it('names the checks it blocked on, each with its link when it has a web one', () => {
    const block = {
      at: iso(60),
      reason: 'La misma falla se repite',
      excerpt: 'ronin intentó arreglarlo 2 veces.',
      url: 'https://github.com/acme/tienda/issues/41',
      checks: [{ name: 'test', url: 'https://ci.example.com/jobs/1' }, { name: 'lint' }, { name: 'raro', url: 'javascript:alert(1)' }],
    };

    const { container } = show({ item: { status: 'blocked', block } });

    const links = [...container.querySelectorAll('.blockbar a')].map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target')]);
    expect(links).toEqual([['test ↗', 'https://ci.example.com/jobs/1', '_blank']]);
    expect(container.querySelector('.failing')?.textContent).toBe('Fallan:test ↗lintraro');
  });

  describe('a run that stopped (#1189)', () => {
    const url = 'https://github.com/acme/tienda/issues/41';
    const slices = [
      { index: 0, title: 'Leer pedidos', prNumber: 50, status: 'merged' as const },
      { index: 1, title: 'Exportar a CSV', prNumber: 51, status: 'open' as const },
    ];
    const stopped = (block: Record<string, unknown>) =>
      show({
        item: { status: 'blocked', slices, block: { at: iso(60), reason: 'ronin necesita información para seguir con este issue', url, ...block } },
      } as ItemRead);

    it('names the slice that stopped and says what it reported, its questions apart', () => {
      const { container } = stopped({
        excerpt: 'Falta el permiso del bucket.',
        waitingFor: 'answer',
        questions: [{ text: '¿Dónde?', options: [] }],
        slice: { index: 1, title: 'Exportar a CSV' },
      });

      expect(notices(container)).toEqual(['Bloqueado hace 1h en la parte 2, Exportar a CSV. Falta una respuesta para seguir.Falta el permiso del bucket.']);
      expect(screen.getByRole('button', { name: 'Exportar a CSV' })).not.toBeNull();
    });

    it('shows what it reported as the reason when it left no questions', () => {
      const { container } = stopped({ excerpt: 'No se sabe qué columnas lleva el CSV.', waitingFor: 'answer' });

      expect(notices(container)).toEqual(['Bloqueado hace 1h. No se sabe qué columnas lleva el CSV.']);
    });

    it('says what a person has to do, and that marking it done goes on from its PR', () => {
      const { container } = stopped({
        reason: 'Falta que alguien haga algo para seguir con este issue',
        excerpt: 'Agregar el job a ci.yml.',
        waitingFor: 'task',
        slice: { index: 1, title: 'Exportar a CSV' },
        prUrl: 'https://github.com/acme/tienda/pull/51',
      });

      expect(notices(container)[0]).toBe(
        'Falta que alguien haga esto, desde hace 1h, en la parte 2, Exportar a CSV. Agregar el job a ci.yml.Al marcarlo como hecho, el trabajo sigue desde #51, sin rehacer la parte.',
      );
    });
  });

  it('says who paused it and why, apart from the red of a block', () => {
    const { container } = show({ item: { paused: { by: 'ana-dev', at: iso(120), reason: 'Cambió la prioridad.' } } as ItemRead['item'] });

    expect(container.querySelector('.blockbar.calm b')?.textContent).toBe('Pausado por ana-dev hace 2h.');
    expect(notices(container)[0]).toContain('Cambió la prioridad.');
  });

  it("says it waits for its repo's quota, or for its account to sign in again", () => {
    const wait = { repo: 'acme/tienda', resetAt: new Date(NOW + 3_600_000).toISOString(), window: 'five_hour' };

    const quota = notices(show({}, { quotaWaits: [wait] } as never).container);
    cleanup();
    const login = notices(show({}, { quotaWaits: [{ ...wait, login: true, hint: 'Corre `claude login`.' }] } as never).container);

    expect(quota[0]).toContain('Se agotó la ventana de 5 h');
    expect(login[0]).toContain('Espera que se vuelva a iniciar sesión.');
    expect(login[0]).toContain('Corre claude login.');
  });

  describe('going on with another agent', () => {
    const wait = { repo: 'acme/tienda', resetAt: new Date(NOW + 3_600_000).toISOString() };
    const codex = { id: '2', name: 'Codex' };
    const waiting = (work: object | undefined, waits: object[], snap: object = {}) =>
      show({ item: { work } as never }, { quotaWaits: waits, ...snap } as never);

    it('asks for the one available from the notice, and says it', async () => {
      // Arrange
      const { shell } = waiting({}, [{ ...wait, others: [codex] }]);

      // Act
      fireEvent.click(screen.getByRole('button', { name: 'Continuar con Codex' }));
      await vi.waitFor(() => expect(shell.toast).toHaveBeenCalled());

      // Assert
      const asked = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/agent'))!;
      expect(asked[1]).toMatchObject({ method: 'POST', body: '{"agent":"2"}' });
      expect(shell.toast).toHaveBeenCalledWith('El trabajo continúa con Codex.');
    });

    it('offers several in a menu', () => {
      waiting({}, [{ ...wait, others: [codex, { id: '3', name: 'Claude · contoso' }] }]);

      fireEvent.click(screen.getByRole('button', { name: 'Acciones de la espera de cuota' }));

      expect(screen.getByRole('menuitem', { name: 'Continuar con Codex' })).not.toBeNull();
      expect(screen.getByRole('menuitem', { name: 'Continuar con Claude · contoso' })).not.toBeNull();
    });

    it("doesn't offer it without another agent, on an issue nobody delegated, or to who may not", () => {
      const offered = [
        waiting({}, [{ ...wait, others: [] }]),
        waiting(undefined, [{ ...wait, others: [codex] }]),
        waiting({}, [{ ...wait, others: [codex] }], { access: { admin: false, repos: [] } }),
      ].map(({ container, unmount }) => {
        const said = [notices(container).length, container.querySelectorAll('.blockbar button').length];
        unmount();

        return said;
      });

      expect(offered).toEqual([
        [1, 0],
        [1, 0],
        [1, 0],
      ]);
    });

    it("waits for the agent the work chose, not for the repository's", () => {
      const other = notices(waiting({ agent: '2' }, [{ ...wait, others: [codex] }]).container);
      cleanup();
      const own = notices(waiting({ agent: '2' }, [{ ...wait, agent: '2', others: [] }]).container);

      expect(other).toEqual([]);
      expect(own[0]).toContain('de la cuenta elegida para este trabajo');
    });
  });

  it("says who it waits for, not «esperando a alguien», and its PR's number once, on its tab (#1231)", () => {
    // Arrange
    const waiting = { status: 'waiting' as const, note: 'esperando review en #42' };

    // Act
    const { container } = show({ item: waiting });
    const shown = chips(container);
    const said = container.querySelector('.head .state')!.textContent;

    // Assert
    expect(shown).toContain('espera tu review');
    expect(shown).not.toContain('esperando a alguien');
    expect(said).not.toContain('esperando review en #42');
  });

  it('says which part of a spec waits for a review and how its checks go, and leaves its preview to its page (#1231)', () => {
    // Arrange
    const slices = [
      { index: 0, title: 'Modelo', prNumber: 40, status: 'merged' },
      { index: 1, title: 'Endpoint', prNumber: 42, status: 'open' },
    ];
    const spec = {
      status: 'waiting' as const,
      note: 'esperando review en #42',
      slices,
      pr: { ...itemRead().snap.items[0]!.pr!, checks: [{ name: 'ci', outcome: 'pending' }] },
    };

    // Act
    const { container } = show({ item: spec as never });
    const shown = chips(container);

    // Assert
    expect(shown).toContain('la parte 2 espera tu review');
    expect(shown).toContain('parte 2: checks corriendo ▾');
    expect(container.querySelector('#pvchip')).toBeNull();
  });

  it("reads a part's PR from its own page, which the list doesn't have, and says its auto-merge (#1231)", () => {
    // Arrange
    const pr = doc({ number: 670, state: 'OPEN', reviewDecision: 'APPROVED', autoMerge: true });

    // Act
    const { container } = show({ item: { pr: undefined }, detail: detail({ pr }) });
    const shown = chips(container);

    // Assert
    expect(shown).toContain('#670: aprobado');
    expect(shown).toContain('#670: auto-merge activo');
  });

  it('has no chip of its own while waiting for something else: its note or its notice says it (#1231)', () => {
    // Arrange
    const conflicts = { status: 'waiting' as const, note: 'conflictos en #42' };

    // Act
    const { container } = show({ item: conflicts });

    // Assert
    expect(chips(container)).not.toContain('esperando a alguien');
    expect(chips(container)).not.toContain('espera tu review');
    expect(container.querySelector('.head .state')!.textContent).toContain('conflictos en #42');
  });

  it('is not there when nothing holds the item', () => {
    const { container } = show();

    expect(notices(container)).toEqual([]);
  });
});

describe("the head's buttons (#1081)", () => {
  const pr = (over: Parameters<typeof doc>[0] = {}) =>
    doc({ number: 42, author: 'beto-dev', headRefName: 'telefono', isDraft: false, mergeable: 'MERGEABLE', baseRefName: 'main', decisions: [], ...over });
  const buttons = (container: HTMLElement) => [...container.querySelectorAll('.head .row button')].map((b) => b.textContent);

  it("are the item's list: what it offers, with its labels: the next step, and the rest in Acciones", () => {
    const actions = [headAction('approve'), headAction('request-changes'), headAction('merge'), headAction('close-pr')];

    const { container } = show({ detail: detail({ pr: pr(), actions }) });

    expect(buttons(container)).toEqual(['Aprobar A', 'Acciones M ▾']);
    expect(screen.getByRole('button', { name: 'Aprobar A' }).getAttribute('title')).toBe(`${headAction('approve').help} (A)`);
  });

  it("the chip of its state says its pull request's, and changes it: Cerrar is there (#1198)", () => {
    // Arrange
    const { container } = show({ detail: detail({ pr: pr(), actions: [headAction('to-draft'), headAction('close-pr')] }) });
    const chip = screen.getByRole('button', { name: /Abierto/ });

    // Act
    fireEvent.click(chip);
    const offered = screen.getAllByRole('menuitem').map((b) => b.querySelector('b')!.textContent);
    fireEvent.click(screen.getByRole('menuitem', { name: /Cerrar/ }));

    // Assert
    expect(chip.getAttribute('title')).toBe('Pull request abierto (#42)');
    expect(offered).toEqual(['Volver a borrador', 'Cerrar el pull request']);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(container.querySelector('.drop.crit #dtext')).not.toBeNull();
  });

  it('a draft says so once, on the chip, and only offers it for review (#1198)', () => {
    // Arrange
    const item = { note: '#42 en borrador', pr: { ...itemRead().snap.items[0]!.pr!, isDraft: true } };
    const { container } = show({ item, detail: detail({ pr: pr({ isDraft: true }), actions: [headAction('to-ready')] }) });

    // Act
    fireEvent.click(screen.getByRole('button', { name: /Borrador/ }));

    // Assert
    expect(screen.getAllByRole('menuitem').map((b) => b.querySelector('b')!.textContent)).toEqual(['Pasar a listo para review']);
    expect(container.querySelector('.head .state')!.textContent).not.toContain('#42 en borrador');
  });

  it('is only the state for who cannot change it', () => {
    const { container } = show({ detail: detail({ pr: pr(), actions: [] }) });

    expect(container.querySelector('.head .ghs')!.tagName).toBe('SPAN');
  });

  it("aren't there when the list offers none: neither deciding nor the review", () => {
    const { container } = show({ detail: detail({ pr: pr(), actions: [] }) });

    expect(buttons(container)).toEqual([]);
  });

  it('leave a draft its review panel, which the list does not decide', () => {
    const { container } = show({ detail: detail({ pr: pr({ isDraft: true }) }) });

    fireEvent.click(screen.getByRole('button', { name: /^Revisar/ }));

    expect(buttons(container)[0]).toBe('Revisar el pull request #42');
    expect(container.querySelector('.head .rpanel')).not.toBeNull();
  });
});

describe("an issue's slices", () => {
  const slices = [
    { index: 0, title: 'Columnas', prNumber: 5, status: 'merged', dependsOn: [] },
    { index: 1, title: 'Endpoint', prNumber: 6, status: 'open', dependsOn: [0], covers: ['R1', 'R2'] },
    { index: 2, title: 'Pestaña', prNumber: null, status: 'pending', dependsOn: [1] },
  ];
  // tone: keep, the slices' checklist as ronin writes it on GitHub (checklist.ts).
  const body =
    'Hace falta una pestaña.\n\n## Partes\n\n- [x] Parte 1: Columnas — PR: #5\n- [ ] Parte 2: Endpoint — PR: #6\n- [ ] Parte 3: Pestaña — PR: _pending_\n';

  it("say on the part's row that its preview is up, the spec's page having no chip for it (#1231)", () => {
    // Arrange
    const preview = { prNumber: 6, appName: 'tienda', url: 'https://tienda-6.example.com', sha: 'abc' };

    // Act
    const { container } = show({ item: { slices, preview } as unknown as ItemRead['item'], detail: detail({ issue: doc({ body }) }), doc: 'issue' });
    const row = container.querySelectorAll('.sl-list li small')[1]!;

    // Assert
    expect(row.textContent).toContain('preview lista ↗');
    expect(row.querySelector('a')!.getAttribute('href')).toBe('https://tienda-6.example.com');
    expect(container.querySelector('#pvchip')).toBeNull();
  });

  it("are listed under its body with their state and number, instead of the body's checklist", () => {
    const { container } = show({ item: { slices } as ItemRead['item'], detail: detail({ issue: doc({ body }) }), doc: 'issue' });

    const rows = [...container.querySelectorAll('.sl-list li')].map((li) => [li.querySelector('.slt')?.textContent, li.querySelector('small')?.textContent]);

    expect(rows.map(([title]) => title)).toEqual(['1Columnas', '2Endpoint', '3Pestaña']);
    expect(rows[1][1]).toContain('cubre R1, R2');
    expect(rows[2][1]).toBe('espera la parte 2');
    expect(container.querySelector('.sl-list a')?.getAttribute('href')).toBe('https://github.com/acme/tienda/pull/5');
    expect(container.querySelector('.orch .ring-c')?.textContent).toBe('1 / 3');
    expect(container.querySelector('.page')?.textContent).toContain('Hace falta una pestaña.');
    expect(container.querySelector('.page')?.textContent).not.toContain('Parte 1: Columnas');
  });

  it('show a slice done and not yet published as one ronin still implements (#1220)', () => {
    // Arrange
    const done = [
      { index: 0, title: 'Columnas', prNumber: null, status: 'pending', staged: 'review' },
      { index: 1, title: 'Endpoint', prNumber: null, status: 'pending', staged: 'publish' },
      { index: 2, title: 'Pestaña', prNumber: null, status: 'pending' },
    ];
    const run = { id: 'r1', state: 'running', taskType: 'review-pr', sliceIndex: 0, startedAt: '2026-12-20T10:00:00Z' };
    const states = (item: Partial<ItemRead['item']>) => {
      const { container, unmount } = show({ item: { slices: done, ...item } as ItemRead['item'], detail: detail({ issue: doc({ body }) }), doc: 'issue' });
      const rows = [...container.querySelectorAll('.sl-list li small')].map((small) => small.textContent);
      unmount();

      return rows;
    };

    // Act
    const waiting = states({});
    const reviewing = states({ status: 'running', lastRun: run } as unknown as Partial<ItemRead['item']>);

    // Assert
    expect(waiting.slice(0, 2)).toEqual(['en curso', 'en curso']);
    expect(reviewing[0]).toBe('en curso');
  });

  it("aren't there when it's a single one, nor its checklist in the body", () => {
    // tone: keep, the slices' checklist as ronin writes it on GitHub (checklist.ts).
    const single = 'Hace falta una pestaña.\n\n## Partes\n\n- [ ] Parte 1: Columnas — PR: #5\n';

    const { container } = show({ item: { slices: slices.slice(0, 1) } as ItemRead['item'], detail: detail({ issue: doc({ body: single }) }), doc: 'issue' });

    expect(container.querySelector('.orch')).toBeNull();
    expect(container.textContent).not.toContain('partes mergeadas');
    expect(container.querySelector('.page')?.textContent).toContain('Hace falta una pestaña.');
    expect(container.querySelector('.page')?.textContent).not.toContain('Parte 1: Columnas');
  });

  it("aren't there on an issue without them", () => {
    const { container } = show({ doc: 'issue' });

    expect(container.querySelector('.orch')).toBeNull();
  });
});
