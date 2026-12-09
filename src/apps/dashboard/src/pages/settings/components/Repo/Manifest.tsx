import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Repo, Repos } from '@apps/dashboard/src/pages/settings/model.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';

// Where the repo's apps come from (#925): its own ronin.app.json, which
// wins, or the one ronin keeps for a repo that can't have one, edited here.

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

type View = { kind: 'edit'; text: string; error: string | null; saving: boolean } | { kind: 'read'; which: 'own' | 'stored' } | null;

export function ManifestCard({ r }: { r: Repo }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>(null);
  const { own, stored } = r.manifest;
  const [owner, name] = r.repo.split('/');

  const post = async (appManifest: string | null) => {
    const { changed } = (await ok(client.api.settings.repos[':owner'][':name'].$post({ param: { owner, name }, json: { appManifest } }))) as {
      changed: number;
    };
    queryClient.setQueryData(['settings', 'repos'], (await ok(client.api.settings.repos.$get())) as unknown as Repos);

    return changed;
  };
  const save = async () => {
    if (view?.kind !== 'edit' || view.saving) return;
    setView({ ...view, saving: true, error: null });
    try {
      const changed = await post(view.text);
      setView(null);
      shell.toast(changed ? (own === null && stored === null ? 'Guardado. El repositorio ya tiene aplicaciones.' : 'Guardado.') : 'Sin cambios.');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      setView({ ...view, saving: false, error: (error as Error).message });
    }
  };
  const drop = async () => {
    const lost =
      own === null
        ? 'El repositorio se queda sin aplicaciones: sin previews, prototipos, exploración ni portal.'
        : 'No cambia nada: se sigue usando el del repositorio.';
    if (!confirm(`¿Quitar el manifiesto guardado en ronin? ${lost}`)) return;
    try {
      await post(null);
      setView(null);
      shell.toast('Quitado.');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      shell.toast(`No se pudo quitar. ${(error as Error).message}`);
    }
  };
  const edit = (text: string) => setView({ kind: 'edit', text, error: null, saving: false });

  let row;
  if (own !== null) {
    row = (
      <Row
        label="Manifiesto"
        desc="El del repositorio, en la rama base. Una rama que lo cambia levanta sus previews con el suyo."
        ctl={
          <button
            className="btn-s"
            data-ajmanifest="view"
            onClick={() => setView(view?.kind === 'read' && view.which === 'own' ? null : { kind: 'read', which: 'own' })}
          >
            Ver
          </button>
        }
      />
    );
  } else if (stored !== null) {
    row = (
      <Row
        label="Manifiesto"
        desc="El repositorio no tiene uno: se usa el de ronin en todas las ramas."
        ctl={
          view?.kind === 'edit' ? null : (
            <button className="btn-s" data-ajmanifest="edit" onClick={() => edit(stored.text)}>
              Editar
            </button>
          )
        }
        src={
          <>
            <span>
              Lo editó {stored.by}, {when(stored.at)}. Si el repositorio suma el suyo, manda ese.
            </span>
            <button data-ajmanifest="drop" onClick={() => void drop()}>
              Quitar
            </button>
          </>
        }
      />
    );
  } else {
    row = (
      <Row
        label="Manifiesto"
        desc={
          view?.kind === 'edit' ? (
            'Se guarda en ronin y se usa mientras el repositorio no tenga el suyo.'
          ) : (
            <>
              Ni el repositorio ni ronin tienen un{' '}
              <a href={DOCS} target="_blank" rel="noopener">
                ronin.app.json
              </a>
              : sin él no hay previews, prototipos, exploración ni portal.
            </>
          )
        }
        ctl={
          view?.kind === 'edit' ? null : (
            <button className="btn-s primary" data-ajmanifest="write" onClick={() => edit(TEMPLATE)}>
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
      {own !== null && stored !== null ? (
        <div className="aj-note warn">
          ronin también guarda uno para este repositorio, pero no se usa mientras el repositorio tenga el suyo.
          <div className="acts">
            <button
              className="btn-s"
              data-ajmanifest="view-stored"
              onClick={() => setView(view?.kind === 'read' && view.which === 'stored' ? null : { kind: 'read', which: 'stored' })}
            >
              Ver el de ronin
            </button>
            <button className="btn-s" data-ajmanifest="drop" onClick={() => void drop()}>
              Quitar el de ronin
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
            <span className="where">{view.which === 'own' ? 'del repositorio · solo lectura' : 'guardado en ronin · no se usa'}</span>
          </div>
          <textarea readOnly spellCheck={false} value={(view.which === 'own' ? own : stored?.text) ?? ''} aria-label="ronin.app.json" />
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
            <span className="where">guardado en ronin</span>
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
              <span>Ctrl+Enter lo guarda. Las previews que ya están arriba siguen con el anterior.</span>
            )}
            <button className="btn-s" onClick={() => setView(null)}>
              Cancelar
            </button>
            <button className="btn-s primary" data-ajmanifest="save" disabled={view.saving} onClick={() => void save()}>
              Guardar
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
