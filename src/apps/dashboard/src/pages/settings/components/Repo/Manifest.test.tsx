// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { ManifestCard } from './Manifest.js';

// How a repo's apps come up (#925): what ronin learned, with its versions.
// Invented data.
const OWN = '{"apps": {"web": {}}}';
const EARLIER = { text: '{"apps": {"tienda": {"path": "web"}}}', by: 'ana-dev', at: '2026-12-01T10:00:00.000Z', why: 'Editado a mano en Ajustes' };
const STORED = { text: '{"apps": {"tienda": {}}}', by: 'ronin', at: '2026-12-09T14:02:00.000Z', why: 'Construye con pnpm --filter', history: [EARLIER] };
const repo = (manifest: Repo['manifest']) => ({ repo: 'acme/tienda', manifest }) as Repo;

let answer: { status: number; body: unknown } = { status: 200, body: { changed: 1 } };
const posts: unknown[] = [];
beforeEach(() => {
  posts.length = 0;
  answer = { status: 200, body: { changed: 1 } };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
      if (init?.method !== 'POST') return json(200, { repos: [] });
      posts.push(JSON.parse(String(init.body)));
      return json(answer.status, answer.body);
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('ManifestCard', () => {
  it("shows what ronin learned, who changed it and why, and warns when the repo's own is different", () => {
    showPage(<ManifestCard r={repo({ own: OWN, stored: STORED })} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Ver' })[0]);

    expect(screen.getByText(/lo que ronin aprendió/)).toBeTruthy();
    expect(screen.getByText(/ronin, .*: Construye con pnpm --filter/)).toBeTruthy();
    expect(screen.getByText(/ronin usa el suyo/)).toBeTruthy();
    expect((screen.getByLabelText('ronin.app.json') as HTMLTextAreaElement).readOnly).toBe(true);
    expect((screen.getByLabelText('ronin.app.json') as HTMLTextAreaElement).value).toBe(STORED.text);
  });

  it('goes back to an earlier version', async () => {
    const { shell } = showPage(<ManifestCard r={repo({ own: null, stored: STORED })} />);

    fireEvent.click(screen.getByText('Una versión anterior'));
    fireEvent.click(screen.getByRole('button', { name: 'Volver a esta versión' }));

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith(expect.stringMatching(/^Listo: se usa la versión de/)));
    expect(posts).toEqual([{ appManifestRevert: EARLIER.at }]);
    expect(screen.getByText(/ana-dev · Editado a mano en Ajustes/)).toBeTruthy();
  });

  it("shows the repo's own read-only while ronin keeps none", () => {
    showPage(<ManifestCard r={repo({ own: OWN, stored: null })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Ver' }));

    expect(screen.getByText(/la próxima preview parte del ronin.app.json del repositorio/)).toBeTruthy();
    expect((screen.getByLabelText('ronin.app.json') as HTMLTextAreaElement).value).toBe(OWN);
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
  });

  it("edits ronin's, and keeps the box open with the error when it doesn't save", async () => {
    const { shell } = showPage(<ManifestCard r={repo({ own: null, stored: STORED })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const box = screen.getByLabelText('ronin.app.json guardado en ronin') as HTMLTextAreaElement;
    answer = { status: 400, body: { error: 'ronin.app.json debe tener `apps` con al menos una aplicación' } };

    fireEvent.change(box, { target: { value: '{"apps": {}}' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });

    await waitFor(() => expect(screen.getByText(/al menos una aplicación/)).toBeTruthy());
    expect(posts).toEqual([{ appManifest: '{"apps": {}}' }]);
    expect(screen.getByText(/se usa en todas las ramas/)).toBeTruthy();
    expect(shell.toast).not.toHaveBeenCalled();
  });

  it('writes one from the template when neither has one', async () => {
    const { shell } = showPage(<ManifestCard r={repo({ own: null, stored: null })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Escribir uno' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado. El repositorio ya tiene aplicaciones.'));
    expect(String((posts[0] as { appManifest: string }).appManifest)).toContain('"apps"');
    expect(screen.queryByLabelText('ronin.app.json guardado en ronin')).toBeNull();
  });

  it("takes ronin's out", async () => {
    const { shell } = showPage(<ManifestCard r={repo({ own: null, stored: STORED })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Quitado.'));
    expect(posts).toEqual([{ appManifest: null }]);
  });
});
