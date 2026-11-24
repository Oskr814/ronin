// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { specKey } from '@apps/dashboard/src/lib/spec.js';
import { Item } from './Item.js';
import { detail, itemRead, NOW } from './test-view.js';

// A spec's conversation in the issue's tab (#772): the chat with ronin, its
// suggestions, and the box that writes to it. Invented data.

const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const session = {
  id: 'sp1',
  repo: 'acme/tienda',
  issue: '41',
  issueNumber: 41,
  issueKey: 'acme/tienda#41',
  workId: null,
  item: 'acme/tienda#41',
  appName: 'tienda',
  requestedBy: 'ana-dev',
  status: 'open',
  outcome: null,
  branch: 'ronin/41/spec',
  baseSha: 'a41c9e2f0',
  specDir: 'docs/ronin/specs/2026-10-21-telefono-cliente',
  files: [],
  prNumber: null,
  costUsd: 0.3,
  agentMs: 40_000,
  error: null,
  stoppedBy: null,
  startedAt: iso(20),
  activeAt: iso(2),
  endedAt: null,
};
const message = (over: Record<string, unknown>) => ({
  author: 'ronin',
  text: '',
  attachments: [],
  status: 'done',
  steps: [],
  suggestions: [],
  changed: [],
  createdAt: iso(10),
  endedAt: iso(9),
  ...over,
});
const answered = [
  message({ n: 1, author: 'ana-dev', text: 'Empieza por la ficha', attachments: [{ name: 'ficha.png', type: 'image/png', size: 20_480 }] }),
  message({
    n: 2,
    text: 'Encontré la ficha en `web/src/Ficha.tsx`. ¿El teléfono se muestra también en la lista?',
    suggestions: [
      { text: 'Sí, en las dos', recommended: true },
      { text: 'Solo en la ficha', recommended: false },
    ],
    changed: [{ file: 'spec.md', section: 'R1' }],
  }),
];

let posted: Array<[string, FormData | unknown]> = [];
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
        if (url.startsWith('/api/spec?')) return json({ session, messages: answered });
        if (url.endsWith('/detail')) return json(detail());
        return json({});
      }
      posted.push([url, init.body instanceof FormData ? init.body : JSON.parse(String(init.body ?? 'null'))]);
      return json({ n: 3 });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

function show(messages = answered, over: Record<string, unknown> = {}) {
  const shown = itemRead({ doc: 'issue' });

  return showPage(<Item id={shown.id} />, {
    shell: testShell(),
    snap: shown.snap,
    data: [...shown.data, [specKey(shown.id), { session: { ...session, ...over }, messages }]],
  });
}

describe("a spec's conversation in the Issue tab", () => {
  it('shows ronin on the left and the team on the right, with what it changed and the attachments', () => {
    // Act
    const { container } = show();

    // Assert
    const msgs = [...container.querySelectorAll('.spec-thread .msg')];
    expect(msgs.map((m) => m.classList.contains('mine'))).toEqual([true, false]);
    expect(container.querySelector('.spec-mark')?.textContent).toContain('ana-dev pidió un spec · aplicación tienda');
    expect(container.querySelector('.att-f')?.getAttribute('href')).toBe('/api/spec/sp1/attachments/1/0');
    expect(container.querySelector('.changed')?.textContent).toBe('Cambió en el spec: spec.md · R1');
    expect(container.querySelector('.spec-conv h3')?.textContent).toBe('Spec con ronin borrador');
  });

  it("sends a suggestion as the person's message", async () => {
    // Arrange
    show();

    // Act
    fireEvent.click(screen.getByRole('button', { name: /Sí, en las dos/ }));

    // Assert
    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/spec/sp1/messages']));
    expect((posted[0]![1] as FormData).get('text')).toBe('Sí, en las dos');
  });

  it('sends what is written with Ctrl Enter, with its files', async () => {
    // Arrange
    show();
    const box = screen.getByRole('textbox', { name: 'Mensaje para ronin sobre el spec' });
    const file = new File(['png'], 'lista.png', { type: 'image/png' });

    // Act
    fireEvent.change(document.querySelector('.spec-composer input[type=file]')!, { target: { files: [file] } });
    fireEvent.change(box, { target: { value: 'Y en la lista también' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    const form = posted[0]![1] as FormData;
    expect(form.get('text')).toBe('Y en la lista también');
    expect((form.get('files') as File).name).toBe('lista.png');
  });

  it('refuses a file it does not read before sending it', () => {
    // Arrange
    show();

    // Act
    fireEvent.change(document.querySelector('.spec-composer input[type=file]')!, { target: { files: [new File(['x'], 'app.exe')] } });

    // Assert
    expect(document.querySelector('.att-bad')?.textContent).toContain('«app.exe» no se puede adjuntar');
    expect(document.querySelector('.spec-composer .att')).toBeNull();
  });

  it('shows one indicator while ronin answers, with its last step, and holds the box', () => {
    // Arrange
    const working = [
      ...answered,
      message({ n: 3, author: 'ana-dev', text: 'Y en la lista', status: 'taken' }),
      message({ n: 4, status: 'working', steps: ['Leyó web/src/Lista.tsx'] }),
    ];

    // Act
    const { container } = show(working);

    // Assert
    expect(container.querySelectorAll('.typing')).toHaveLength(1);
    expect(container.querySelector('.typing')?.textContent).toBe('Leyó web/src/Lista.tsx…');
    expect(screen.getByRole('button', { name: 'Enviar' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: /Sí, en las dos/ })).toBeNull();
    expect(container.querySelector('.spec-conv h3')?.textContent).toBe('Spec con ronin ronin responde');
  });

  it('closes the box once stopped, and says who stopped it', () => {
    // Act
    const { container } = show(answered, { status: 'closed', outcome: 'stopped', stoppedBy: 'luis-qa', endedAt: iso(1) });

    // Assert
    expect(screen.queryByRole('textbox', { name: 'Mensaje para ronin sobre el spec' })).toBeNull();
    expect(container.querySelector('.spec-closed')?.textContent).toContain('luis-qa detuvo el spec');
  });
});
