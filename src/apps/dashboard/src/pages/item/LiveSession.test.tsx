// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { liveKey } from '@apps/dashboard/src/lib/live.js';
import { Item } from './Item.js';
import { detail, itemRead, NOW } from './test-view.js';

// A live edit session on the PR's preview (#752), from the dashboard: its
// section in the Preview tab, finishing it, and its changes in Archivos.
// Invented data.

const up = { prNumber: 42, appName: 'tienda', url: 'https://runner.ejemplo.ts.net:20031', sha: 'a41c9e2f0', startedAt: '2026-10-21T14:35:00Z' };
const live = { id: 's1', owner: 'ana-dev', status: 'open', files: 2 };
const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const session = {
  id: 's1',
  repo: 'acme/tienda',
  prNumber: 42,
  owner: 'ana-dev',
  status: 'open',
  baseSha: 'a41c9e2f0',
  headRef: 'ronin/41/telefono',
  files: [
    { path: 'web/src/Ficha.tsx', status: 'modified', additions: 1, deletions: 1, requests: [1] },
    { path: 'web/src/Telefono.tsx', status: 'added', additions: 2, deletions: 0, requests: [2] },
  ],
  requests: 2,
  costUsd: 0.09,
  agentMs: 43_000,
  startedAt: iso(18),
  activeAt: iso(2),
};
const requests = [
  {
    n: 1,
    text: 'El teléfono en negrita',
    pick: { label: '<span> «Teléfono»' },
    status: 'done',
    steps: ['Editó web/src/Ficha.tsx'],
    reply: 'Lo puse en negrita.',
    startedAt: iso(10),
    endedAt: iso(9),
  },
  {
    n: 2,
    text: 'Un ícono al lado',
    pick: null,
    status: 'done',
    steps: ['Escribió web/src/Telefono.tsx'],
    reply: 'Agregué el ícono.',
    startedAt: iso(5),
    endedAt: iso(4),
  },
];
const patches = {
  base: 'a41c9e2f0',
  files: [
    { ...session.files[0], patch: '@@ -1,3 +1,3 @@\n const a = 1;\n-<span>{tel}</span>\n+<b>{tel}</b>\n const d = 5;' },
    { ...session.files[1], patch: '@@ -0,0 +1,2 @@\n+export const Telefono = () => null;\n+export default Telefono;' },
  ],
};

let posted: Array<[string, unknown]> = [];
beforeEach(() => {
  posted = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (!init?.method || init.method === 'GET') {
        if (url.endsWith('/api/live/s1')) return json({ session, requests });
        if (url.endsWith('/api/live/s1/files')) return json(patches);
        if (url.endsWith('/files/mine')) return json({ viewed: [], review: null });
        if (url.endsWith('/files')) return json({ pr: 42, author: 'ronin-bot', headSha: 'a41c9e2f0', files: [], threads: [] });
        if (url.endsWith('/detail')) return json(detail());
        return json({});
      }
      posted.push([url, JSON.parse(String(init?.body ?? 'null'))]);
      if (url === '/api/live') return json({ session: { id: 's9' } });
      return json({ ok: true });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

function show(opts: { me?: string; doc?: string; preview?: unknown; actions?: unknown[]; admin?: boolean } = {}) {
  const shown = itemRead({
    item: { preview: (opts.preview ?? { ...up, live }) as never },
    detail: detail({ actions: (opts.actions ?? []) as never }),
    doc: opts.doc ?? 'preview',
    me: opts.me ?? 'ana-dev',
  });
  const shell = testShell();
  if (opts.admin) (shown.snap as { access?: unknown }).access = { admin: true, repos: [] };

  return showPage(<Item id={shown.id} />, { shell, snap: shown.snap, data: [...shown.data, [liveKey('s1'), { session, requests }]] });
}

describe('a live edit session in the Preview tab', () => {
  it('says the URL shows unsaved changes, and goes through the session', () => {
    const { container } = show();

    expect(container.querySelector('.pvt a.url')?.getAttribute('href')).toBe('/api/live/s1/enter');
    expect(container.querySelector('.pvt-live')?.textContent).toContain('Sesión en vivo de ana-dev · 2 archivos sin guardar');
    expect(screen.queryByRole('button', { name: /Editar en vivo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bajarla' })).toBeNull();
  });

  it('shows what the session has so far and its requests', () => {
    const { container } = show();

    expect([...container.querySelectorAll('.lv-stat span')].map((s) => s.textContent)).toEqual(['pedidos', 'sin guardar', 'líneas', 'del agente · US$0,09']);
    expect(container.querySelector('.lv-stat')?.textContent).toContain('+3−1');
    expect([...container.querySelectorAll('.pvt-tl .t')].map((t) => t.textContent)).toEqual(['El teléfono en negrita<span> «Teléfono»', 'Un ícono al lado']);
  });

  it('lets its owner finish it with a new commit, its message from the requests', async () => {
    show();

    fireEvent.click(screen.getByRole('button', { name: 'Finalizar sesión' }));
    const box = screen.getByRole('textbox', { name: 'Mensaje del commit' }) as HTMLTextAreaElement;
    expect(box.value).toBe('Ajustes de la sesión en vivo\n\n- El teléfono en negrita\n- Un ícono al lado');
    fireEvent.click(screen.getByRole('button', { name: 'Hacer commit y finalizar' }));

    await waitFor(() => expect(posted).toEqual([['/api/live/s1/finish', { message: box.value, amend: false }]]));
  });

  it('lets its owner correct the last commit instead, starting from its title', async () => {
    show();

    fireEvent.click(screen.getByRole('button', { name: 'Finalizar sesión' }));
    fireEvent.click(screen.getByRole('radio', { name: /Corregir el último commit/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Corregir y finalizar' }));

    await waitFor(() =>
      expect(posted[0]![1]).toMatchObject({ amend: true, message: expect.stringMatching(/^Mostrar el teléfono del cliente\n\n- El teléfono/) }),
    );
  });

  it('shows it read-only to anyone else', () => {
    const { container } = show({ me: 'luis-qa' });

    expect(screen.queryByRole('button', { name: 'Finalizar sesión' })).toBeNull();
    expect(container.querySelector('.pvt-acts')?.textContent).toContain('Solo ana-dev pide cambios, finaliza o descarta en esta sesión.');
  });
});

describe("a live edit session's changes in Archivos", () => {
  it("opens on the session's changes, read-only, with the requests that made each", async () => {
    const { container } = show({ doc: 'files' });

    await waitFor(() => expect(container.querySelectorAll('.fcard')).toHaveLength(2));
    expect(container.querySelector('.lv-band')?.textContent).toContain('lo que cambió la sesión en vivo de ana-dev (tú) sobre a41c9e2');
    expect([...container.querySelectorAll('.fcard .lv-req')].map((r) => r.textContent)).toEqual(['pedido 1', 'pedido 2']);
    expect(container.querySelector('.fdiff tr.add .c')?.textContent).toContain('<b>{tel}</b>');
    expect(container.querySelector('.fdiff .fl')).toBeNull();
    expect(container.querySelector('.doctab[aria-selected="true"] .lv-c')?.textContent).toBe('+2');
  });

  it("switches to the PR's files", async () => {
    const { container } = show({ doc: 'files' });
    await waitFor(() => expect(container.querySelector('.lv-src')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /^Pull request/ }));

    await waitFor(() => expect(container.querySelector('.lv-src [aria-pressed="true"]')?.textContent).toMatch(/^Pull request/));
    expect(container.querySelector('.lv-band')).toBeNull();
  });
});

describe('Editar en vivo from Acciones', () => {
  it('opens the preview with the chat in a new tab, without asking anything', async () => {
    const tab = { location: { href: '' }, close: vi.fn() };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    const action = { id: 'live-edit', label: 'Editar en vivo', command: 'editar en vivo', help: '', target: 42, opens: 'live', preview: '' };
    show({ preview: up, actions: [action] });

    fireEvent.click(screen.getByRole('button', { name: /Acciones/ }));
    fireEvent.click(screen.getByText('Editar en vivo'));

    await waitFor(() => expect(tab.location.href).toBe('/api/live/s9/enter'));
    expect(posted).toEqual([['/api/live', { item: 'acme/tienda#41' }]]);
  });
});

describe('a session closed without finishing', () => {
  const kept = { id: 's0', owner: 'ana-dev', branch: 'ronin/41/telefono-vivo', files: 2, endedAt: iso(120), reason: 'idle', by: null };

  it('shows what it kept on its branch apart, and lets its owner apply it with a message', async () => {
    const { container } = show({ preview: { ...up, kept } });

    expect([...container.querySelectorAll('.pvt h2')].map((h) => h.textContent)).toContain('Cambios que quedaron de una sesión');
    expect(container.textContent).toContain('2 archivos de la sesión de ana-dev');
    expect(container.textContent).toContain(
      'La sesión se cerró por inactividad. Sus cambios no están en el pull request: quedaron en la rama ronin/41/telefono-vivo',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar al pull request' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Mensaje del commit' }), { target: { value: 'Teléfono en negrita' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    await waitFor(() => expect(posted).toEqual([['/api/live/s0/kept/apply', { message: 'Teléfono en negrita' }]]));
  });

  it('takes them up again in a new session', async () => {
    const tab = { location: { href: '' }, close: vi.fn() };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    show({ preview: { ...up, kept } });

    fireEvent.click(screen.getByRole('button', { name: 'Retomarlos en una sesión ↗' }));

    await waitFor(() => expect(tab.location.href).toBe('/api/live/s9/enter'));
    expect(posted).toEqual([['/api/live', { item: 'acme/tienda#41', resumeFrom: 's0' }]]);
  });

  it('lets an administrator discard them, and nobody else decide', async () => {
    show({ preview: { ...up, kept }, me: 'luis-qa', admin: true });

    expect(screen.queryByRole('button', { name: /Retomarlos/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar los cambios' }));

    await waitFor(() => expect(posted).toEqual([['/api/live/s0/kept/discard', {}]]));
  });
});

describe('an administrator and an open session of someone else', () => {
  it('closes it, keeping what is pending', async () => {
    show({ me: 'luis-qa', admin: true });

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la sesión' }));
    expect(document.querySelector('.lv-close p')?.textContent).toContain('queda en la rama ronin/41/telefono-vivo');
    fireEvent.click(screen.getAllByRole('button', { name: 'Cerrar la sesión' }).at(-1)!);

    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/live/s1/close']));
  });
});
