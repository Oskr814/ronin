// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { liveKey } from '@apps/dashboard/src/lib/live.js';
import { Item } from './Item.js';
import { detail, itemRead, NOW } from './test-view.js';

// The chat over the PR's preview (#752, #898), from the dashboard: its
// URL in the preview's panel (#1082), and what an old live session kept.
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
    ...(opts.doc ? { doc: opts.doc } : {}),
    me: opts.me ?? 'ana-dev',
  });
  const shell = testShell();
  if (opts.admin !== undefined) (shown.snap as { access?: unknown }).access = { admin: opts.admin, repos: [] };

  const page = showPage(<Item id={shown.id} />, { shell, snap: shown.snap, data: [...shown.data, [liveKey('s1'), { session, requests }]] });
  // Without a tab, the preview's panel, under its chip's ▾ (#1082).
  if (!opts.doc) fireEvent.click(page.container.querySelector('#pvchip button[aria-haspopup]')!);

  return page;
}

describe("the chat over the preview, in the preview's panel", () => {
  it('opens the URL through the chat, with nothing to open by hand', () => {
    // Act
    const { container } = show();

    // Assert
    expect(container.querySelector('.pvt a.url')?.getAttribute('href')).toBe('/api/live/s1/enter');
    expect(container.textContent).toContain('Desde aquí, la URL abre la aplicación con el chat de ronin: pides un cambio y lo ves en segundos.');
    expect(screen.queryByRole('button', { name: /Pedir cambios en la preview/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cerrar el chat/ })).toBeNull();
  });

  it('tells anyone who cannot write that they watch', () => {
    // Act
    const { container } = show({ me: 'luis-qa', admin: false });

    // Assert
    expect(container.textContent).toContain('la URL abre la aplicación con el chat de ronin: ves lo que se pide.');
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

  it('lets an administrator discard them, and nobody else decide', async () => {
    show({ preview: { ...up, kept }, me: 'luis-qa', admin: true });

    expect(screen.queryByRole('button', { name: 'Aplicar al pull request' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar los cambios' }));

    await waitFor(() => expect(posted).toEqual([['/api/live/s0/kept/discard', {}]]));
  });
});
