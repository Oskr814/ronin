// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { specKey } from '@apps/dashboard/src/lib/spec.js';
import { Item } from './Item.js';
import { detail, itemRead, NOW } from './test-view.js';

// Archivos of a spec in ronin (#1141): its files by their path in its
// folder, never a pull request's, with its versions above them. Invented data.

const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const DIR = '.ronin-spec/tienda/2026-12-21-telefono-cliente';
const session = {
  id: 'sp1',
  repo: 'acme/tienda',
  issue: '41',
  issueNumber: 41,
  item: 'acme/tienda#41',
  requestedBy: 'ana-dev',
  status: 'idle',
  outcome: null,
  branch: null,
  specRepo: '7',
  specDir: DIR,
  files: [{ path: 'spec.md' }, { path: 'design.md' }],
  approvedAt: null,
  approvedBy: null,
  startedAt: iso(20),
  activeAt: iso(2),
  endedAt: null,
};
const versions = [
  { sha: 'b'.repeat(40), subject: 'Agrega el diseño', author: 'ronin', at: iso(3), files: 1 },
  { sha: 'a'.repeat(40), subject: 'Primer borrador', author: 'ronin', at: iso(10), files: 1 },
];

let served: Record<string, unknown> = {};
beforeEach(() => {
  served = {};
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (url.endsWith('/files/visit')) return json({ since: null, unviewed: [] });
      if (url.startsWith('/api/spec?')) return json({ session: { ...session, ...served }, messages: [] });
      if (url.endsWith('/api/spec/sp1/history')) return json({ versions });
      if (url.endsWith(`/api/spec/sp1/history/${'b'.repeat(40)}`))
        return json({ files: [{ path: 'design.md', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+# Diseño' }] });
      if (url.endsWith('/api/spec/sp1/files'))
        return json({
          base: 'a41c9e2f0',
          specDir: DIR,
          files: [
            { path: `${DIR}/spec.md`, status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+# Teléfono', content: '# Teléfono\n' },
            { path: `${DIR}/design.md`, status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+# Diseño', content: '# Diseño\n' },
          ],
        });
      if (url.endsWith('/files/mine')) return json({ viewed: [], review: null });

      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

function show(over: Record<string, unknown> = {}) {
  served = over;
  const spec = { session: { ...session, ...over }, messages: [], prototypes: [], asks: [], earlier: 0 };
  // Approved, its parts have their pull requests: Archivos is still the spec's.
  const slices = [
    { index: 0, title: 'Modelo', prNumber: 211, status: 'merged' as const },
    { index: 1, title: 'Endpoint', prNumber: 212, status: 'open' as const },
  ];
  const shown = itemRead({
    doc: 'files',
    item: { spec: { id: 'sp1', working: false }, pr: undefined, ...(over.approvedAt ? { slices } : {}) },
    detail: detail({
      ref: { kind: 'issue', number: 41 },
      pr: over.approvedAt ? { number: 212 } : undefined,
      spec: { id: 'sp1', status: over.status ?? 'idle', outcome: over.outcome ?? null, local: true },
    } as never),
  });

  return showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [specKey(shown.id), spec]] });
}

describe('Archivos of a spec in ronin (#1141)', () => {
  it('shows its files by their path in its folder, as a draft with no branch, under the tabs Spec, Archivos and Corridas', async () => {
    // Act
    const { container } = show();

    // Assert
    await waitFor(() => expect(container.querySelectorAll('.fcard')).toHaveLength(2));
    expect([...container.querySelectorAll('.fcard')].map((c) => c.getAttribute('data-file')).sort()).toEqual(['design.md', 'spec.md']);
    expect(container.querySelector('.lv-band')?.textContent).toContain('Borrador: los archivos del spec, guardados en ronin');
    expect(container.querySelector('.lv-band')?.textContent).not.toContain('rama');
    expect([...container.querySelectorAll('.doctab')].map((t) => t.firstChild?.textContent)).toEqual(['Spec', 'Archivos', 'Corridas']);
  });

  it('shows what one of its versions changed, and goes back to now', async () => {
    // Arrange
    const { container } = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Versión actual ▾' }));

    // Act
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Agrega el diseño/ }));

    // Assert
    await waitFor(() => expect([...container.querySelectorAll('.fcard')].map((c) => c.getAttribute('data-file'))).toEqual(['design.md']));
    expect(screen.getByRole('button', { name: 'Cambio 2 de 2 ▾' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ver la versión actual' }));
    await waitFor(() => expect(container.querySelectorAll('.fcard')).toHaveLength(2));
  });

  it("says it's fixed once approved, also with its parts' pull requests", async () => {
    // Act
    const { container } = show({ status: 'closed', outcome: 'merged', approvedAt: iso(5), approvedBy: 'ana-dev' });

    // Assert
    await waitFor(() => expect(container.querySelectorAll('.fcard')).toHaveLength(2));
    expect(container.querySelector('.lv-band')?.textContent).toContain('Aprobado por ana-dev');
    expect(container.querySelector('.doctab .c.drf')).toBeNull();
  });
});
