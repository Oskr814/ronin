import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Repo, Repos } from '@apps/dashboard/src/pages/settings/model.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';

// How the repo's apps come up (#925): the manifest ronin keeps, which its
// agent writes and repairs when a preview doesn't come up, with each
// version, who made it and why, and going back to one. Editing it by hand
// stays as the escape hatch. The repo's own ronin.app.json is only where
// ronin starts from while it keeps none.

const DOCS = 'https://oskr814.github.io/ronin/referencia/app-json/';

// What «Escribir uno» starts from: the smallest manifest that brings an app up.
const TEMPLATE = [
  '{',
  // tone: keep (a key of the manifest)
  '  "apps": {',
  '    "web": {',
  '      "path": "web",',
  '      "steps": [',
  '        { "run": "npm ci", "name": "install" },',
  '        { "start": "npm run dev -- --port {{port.web}}", "name": "web" },',
  '        { "wait": "http://127.0.0.1:{{port.web}}" }',
  '      ],',
  '      "baseUrl": "http://127.0.0.1:{{port.web}}",',
  '      "homePath": "/",',
  // tone: keep (a seed user's role, as the product names it)
  '      "users": [{ "role": "admin", "username": "admin@example.com", "password": "seed-admin" }],',
  '      "login": [{ "goto": "/login" }]',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

type View = { kind: 'edit'; text: string; error: string | null; saving: boolean } | { kind: 'read'; key: string; where: string; text: string } | null;

type Version = NonNullable<Repo['manifest']['stored']>;

export function ManifestCard({ r }: { r: Repo }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>(null);
  const { own, stored } = r.manifest;
  const history = stored?.history ?? [];
  const [owner, name] = r.repo.split('/');

  const post = async (json: { appManifest: string | null } | { appManifestRevert: string }) => {
    const { changed } = (await ok(client.api.settings.repos[':owner'][':name'].$post({ param: { owner, name }, json }))) as { changed: number };
    queryClient.setQueryData(['settings', 'repos'], (await ok(client.api.settings.repos.$get())) as unknown as Repos);

    return changed;
  };
  const fail = (what: string, error: unknown) => {
    if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
    shell.toast(`No se pudo ${what}. ${(error as Error).message}`);
  };
  const save = async () => {
    if (view?.kind !== 'edit' || view.saving) return;
    setView({ ...view, saving: true, error: null });
    try {
      const changed = await post({ appManifest: view.text });
      setView(null);
      shell.toast(changed ? (stored === null ? 'Guardado. El repositorio ya tiene aplicaciones.' : 'Guardado como una versión nueva.') : 'Sin cambios.');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      setView({ ...view, saving: false, error: (error as Error).message });
    }
  };
  const drop = async () => {
    const lost =
      own === null
        ? 'El repositorio se queda sin aplicaciones hasta que una preview le pida a ronin que escriba uno.'
        : 'La próxima preview parte otra vez del ronin.app.json del repositorio.';
    if (!confirm(`¿Quitar el manifiesto de ronin, con sus versiones? ${lost}`)) return;
    try {
      await post({ appManifest: null });
      setView(null);
      shell.toast('Quitado.');
    } catch (error) {
      fail('quitar', error);
    }
  };
  const revert = async (version: Version) => {
    try {
      await post({ appManifestRevert: version.at });
      setView(null);
      shell.toast(`Listo: se usa la versión de ${when(version.at)}.`);
    } catch (error) {
      fail('volver a esa versión', error);
    }
  };
  const edit = (text: string) => setView({ kind: 'edit', text, error: null, saving: false });
  const read = (key: string, where: string, text: string) => setView(view?.kind === 'read' && view.key === key ? null : { kind: 'read', key, where, text });

  let row;
  if (stored !== null) {
    row = (
      <Row
        label="Manifiesto"
        desc="Cómo levantar las aplicaciones, lo que ronin aprendió. Lo ajusta solo cuando una preview no levanta, y se usa en todas las ramas."
        ctl={
          view?.kind === 'edit' ? null : (
            <>
              <button className="btn-s" data-ajmanifest="view" onClick={() => read('stored', 'el que usa ronin', stored.text)}>
                Ver
              </button>
              <button className="btn-s" data-ajmanifest="edit" onClick={() => edit(stored.text)}>
                Editar
              </button>
            </>
          )
        }
        src={
          <>
            <span>
              {stored.by}, {when(stored.at)}
              {stored.why ? `: ${stored.why}` : ''}
            </span>
            <button data-ajmanifest="drop" onClick={() => void drop()}>
              Quitar
            </button>
          </>
        }
      />
    );
  } else if (own !== null) {
    row = (
      <Row
        label="Manifiesto"
        desc="ronin todavía no guarda uno: la próxima preview parte del ronin.app.json del repositorio, en la rama base, y lo guarda como suyo."
        ctl={
          <button className="btn-s" data-ajmanifest="view-own" onClick={() => read('own', 'del repositorio · solo lectura', own)}>
            Ver
          </button>
        }
      />
    );
  } else {
    row = (
      <Row
        label="Manifiesto"
        desc={
          view?.kind === 'edit' ? (
            'Se guarda en ronin y se usa en todas las ramas.'
          ) : (
            <>
              ronin todavía no sabe cómo levantar las aplicaciones de este repositorio: la próxima preview le pide a su agente que escriba el{' '}
              <a href={DOCS} target="_blank" rel="noopener">
                manifiesto
              </a>{' '}
              leyendo el repositorio.
            </>
          )
        }
        ctl={
          view?.kind === 'edit' ? null : (
            <button className="btn-s" data-ajmanifest="write" onClick={() => edit(TEMPLATE)}>
              Escribir uno
            </button>
          )
        }
      />
    );
  }

  return (
    <div className="aj-card aj-manifest">
      {row}
      {history.length ? (
        <details className="aj-skill-hist" data-ajmanifest="history">
          <summary>{history.length === 1 ? 'Una versión anterior' : `${history.length} versiones anteriores`}</summary>
          <ul>
            {history.map((version) => (
              <li key={version.at}>
                <b>{when(version.at)}</b> · {version.by}
                {version.why ? ` · ${version.why}` : ''}
                <span className="acts">
                  <button className="btn-s" onClick={() => read(version.at, `versión de ${when(version.at)} · solo lectura`, version.text)}>
                    Ver
                  </button>
                  <button className="btn-s" onClick={() => void revert(version)}>
                    Volver a esta versión
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {own !== null && stored !== null && own.trim() !== stored.text.trim() ? (
        <div className="aj-note">
          El repositorio tiene su propio ronin.app.json, distinto: ronin usa el suyo.
          <div className="acts">
            <button className="btn-s" data-ajmanifest="view-own" onClick={() => read('own', 'del repositorio · no se usa', own)}>
              Ver el del repositorio
            </button>
          </div>
        </div>
      ) : null}
      {view?.kind === 'read' ? (
        <div className="dcomp">
          <div className="dct">
            <span className="dtb" aria-selected="true">
              ronin.app.json
            </span>
            <span className="where">{view.where}</span>
          </div>
          <textarea readOnly spellCheck={false} value={view.text} aria-label="ronin.app.json" />
          <div className="dfoot">
            <button className="btn-s" onClick={() => setView(null)}>
              Cerrar
            </button>
          </div>
        </div>
      ) : null}
      {view?.kind === 'edit' ? (
        <div className="dcomp">
          <div className="dct">
            <span className="dtb" aria-selected="true">
              ronin.app.json
            </span>
            <span className="where">a mano · queda como una versión nueva</span>
          </div>
          <textarea
            autoFocus
            spellCheck={false}
            value={view.text}
            aria-label="ronin.app.json guardado en ronin"
            data-ajmanifest="text"
            onChange={(event) => setView({ ...view, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void save();
              if (event.key === 'Escape') {
                event.stopPropagation();
                setView(null);
              }
              if (event.key === 'Tab') {
                event.preventDefault();
                const box = event.currentTarget;
                box.setRangeText('  ', box.selectionStart, box.selectionEnd, 'end');
                setView({ ...view, text: box.value });
              }
            }}
          />
          <div className="dfoot">
            {view.error ? (
              <span className="bad">{view.error}</span>
            ) : (
              <span>
                <span className="kbd-hint">Ctrl+Enter lo guarda. </span>Las previews que ya están arriba siguen con el anterior.
              </span>
            )}
            <button className="btn-s primary" data-ajmanifest="save" disabled={view.saving} onClick={() => void save()}>
              Guardar
            </button>
            <button className="btn-s" onClick={() => setView(null)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
