// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { StateMap, TrackerStates } from './states-model.js';
import { Settings } from './Settings.js';

// ronin's states mapped to a JIRA project's statuses in Ajustes (#1022),
// with invented data: Tarea and Historia, and QA only in Historia's workflow.

const PAGE = {
  me: { login: 'ana-dev', admin: true },
  perfil: {},
  notificaciones: [],
  linear: [],
  valores: [],
  tareas: [],
  fixed: {},
  agente: { models: ['opus'], efforts: ['high'], model: 'opus', effort: 'high' },
  portal: { url: '' },
  dashboard: { url: '' },
};
const BOTH = ['Tarea', 'Historia'];
const STATES: TrackerStates = {
  statuses: [
    { id: 'todo', name: 'Por hacer', category: 'new', types: BOTH },
    { id: 'doing', name: 'En curso', category: 'indeterminate', types: BOTH },
    { id: 'qa', name: 'QA', category: 'indeterminate', types: ['Historia'] },
    { id: 'cr', name: 'Code review', category: 'indeterminate', types: BOTH },
    { id: 'done', name: 'Hecho', category: 'done', types: BOTH },
  ],
  suggested: { new: ['todo'], ready: ['todo'], in_progress: ['doing', 'qa'], in_review: ['cr'], done: ['done'], discarded: [] },
  map: null,
  readAt: new Date().toISOString(),
};
const connection = { id: '11', name: 'JIRA · northwind', site: 'https://northwind.atlassian.net', credential: true, check: { ok: true, projects: [] } };

let states: TrackerStates = STATES;
const calls: Array<{ path: string; body: { states?: StateMap | null } }> = [];

beforeEach(() => {
  calls.length = 0;
  states = { ...STATES };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (init?.method === 'POST') calls.push({ path, body });
      if (path.endsWith('/jira/states')) states = { ...states, map: body.states };
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/settings') return json(PAGE);
      if (path === '/api/settings/accounts') return json({ plans: [], cuentas: [] });
      if (path.startsWith('/api/settings/integrations'))
        return json({
          db: true,
          ready: true,
          missing: [],
          key: true,
          personal: false,
          code: null,
          issues: null,
          options: { github: false },
          jira: {
            connections: [connection],
            scope: { connectionId: '11', projectKey: 'APP', projectName: 'Aplicación' },
            types: [
              { id: '3', name: 'Tarea', default: true },
              { id: '2', name: 'Historia', default: false },
            ],
            states,
          },
        });
      return json({
        db: true,
        workspaces: [{ slug: 'default', name: 'Northwind', repos: [], agents: [], issues: null, code: null, ready: true, missing: [] }],
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = () => {
  Object.assign(S.aj, { sec: 'workspaces', login: null, repo: null, cuenta: null, f: null, integration: 'jira', workspace: 'default' });
  return showPage(<Settings />, { snap: testSnapshot({ repos: [] }) }).shell;
};
const row = async (state: string) =>
  (await screen.findByText('Estado del trabajo')).closest('table')!.querySelector<HTMLElement>(`[data-staterow="${state}"]`)!;

describe('Ajustes → JIRA → Estados (#1022)', () => {
  it("starts from ronin's suggestion and says where each type ends up", async () => {
    // Arrange
    show();

    // Act
    const progress = await row('in_progress');
    const discarded = await row('discarded');

    // Assert
    expect(within(progress).getByText('QA')).toBeTruthy();
    expect(within(discarded).getByText('Sin estado propio: va al de Hecho, con la etiqueta ronin:discarded.')).toBeTruthy();
    expect(screen.getByText(/Se eligen solos por su categoría/)).toBeTruthy();
    expect((screen.getByText('Restablecer') as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves the whole mapping on each change: a destination, a removal, a status added', async () => {
    // Arrange
    show();
    const review = await row('in_review');

    // Act
    fireEvent.click(within(review).getByText('Agregar'));
    fireEvent.click(within(review).getByRole('menuitem', { name: /QA/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(within(await row('in_review')).getByText('QA'));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.click(within(await row('in_review')).getByLabelText('Quitar Code review'));
    await waitFor(() => expect(calls).toHaveLength(3));

    // Assert
    expect(calls.map((c) => c.path)).toEqual(Array(3).fill('/api/settings/integrations/jira/states'));
    expect(calls.map((c) => c.body.states?.in_review)).toEqual([['cr', 'qa'], ['qa', 'cr'], ['qa']]);
    expect(calls[2]!.body.states?.in_progress).toEqual(['doing', 'qa']);
    expect(within(await row('in_review')).getByText('Tarea no tiene «QA»: queda en «En curso».')).toBeTruthy();
  });

  it("goes back to ronin's with Restablecer, and reads the statuses again", async () => {
    // Arrange
    states = { ...STATES, map: { ...STATES.suggested, done: [] } };
    show();
    expect(within(await row('done')).getByText(/Sin estado: no se puede reflejar Hecho/)).toBeTruthy();

    // Act
    fireEvent.click(screen.getByText('Restablecer'));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(screen.getByText('Volver a leer'));
    await waitFor(() => expect(calls).toHaveLength(2));

    // Assert
    expect(calls).toEqual([
      { path: '/api/settings/integrations/jira/states', body: { connection: '11', states: null } },
      { path: '/api/settings/integrations/jira/states/read', body: { connection: '11' } },
    ]);
  });
});
