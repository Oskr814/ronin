import { Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useCommonWords } from './hooks.js';
import { lazyNamed } from './lazy.js';
import { capital, type Words } from '../lib/words.js';
import { closeExploreNow, LINK_ENTRY, S, toggleKeysHelp } from './state.js';
import { isGithubUrl } from '@apps/dashboard/src/lib/github-web.js';

// The two dialogs nobody sees on opening the dashboard, each its own file (#504).
const ExploreNow = lazyNamed(() => import('../pages/explorations/ExploreNow.js'), 'ExploreNow');
const NewIssue = lazyNamed(() => import('./NewIssue.js'), 'NewIssue');

// What opens on top of the page, on the body: a note, the keys' help, a new
// issue, Explorar ahora, and the notice to log in again in another tab.

// What went well comes with a check; what couldn't be done, without.
export const toastDone = (message: string) => !/^(No se pudo|Ningún|Sin cambios)/.test(message);

export function Toast() {
  const t = S.toast;
  if (!t) return null;
  const done = toastDone(t.message);
  return createPortal(
    <div key={t.id} className={`toast${t.leaving ? ' leaving' : ''}`} role={done ? 'status' : 'alert'}>
      {done && (
        <span className="tick" aria-hidden="true">
          ✓
        </span>
      )}
      {t.message}
      {t.url && isGithubUrl(t.url) ? (
        <>
          {' '}
          <a href={t.url} target="_blank" rel="noopener">
            Ver ↗
          </a>
        </>
      ) : null}
    </div>,
    document.body,
  );
}

export function Relogin() {
  if (!S.relogin) return null;
  if (S.entry === 'link')
    return createPortal(
      <div id="relogin" className="relogin" role="alert">
        <span>
          {S.relogin} Lo que escribiste sigue aquí: entra en otra pestaña y vuelve a enviarlo. {LINK_ENTRY}
        </span>
      </div>,
      document.body,
    );
  return createPortal(
    <div id="relogin" className="relogin" role="alert">
      <span>{S.relogin} Lo que escribiste sigue aquí: entra en otra pestaña y vuelve a enviarlo.</span>
      <a
        className="btn-s primary"
        href="/"
        target="_blank"
        rel="noopener"
        onClick={() => {
          S.reloginOpened = true;
        }}
      >
        Entrar
      </a>
    </div>,
    document.body,
  );
}

const keysHelp = (w: Words): Array<[string, Array<[string, string]>]> => [
  [
    'Moverse',
    [
      ['1 – 9', 'Ir a una pestaña'],
      ['j / k', 'Siguiente / anterior sección, comentario, archivo o ficha'],
      ['d / u', 'Media página abajo / arriba'],
      ['gg / G', 'Al inicio / al final'],
      [']p / [p', `Siguiente / anterior ${w.change.one} del agente que espera una decisión`],
    ],
  ],
  [
    `En ${w.change.a} del agente`,
    [
      ['A', 'Aprobar: aprueba y mergea (↵ confirma)'],
      ['X', `Cerrar ${w.change.the} (Ctrl ↵ confirma)`],
      ['I', 'Fuera del texto del cierre: cerrar también el issue, o no'],
    ],
  ],
  [
    'Acciones',
    [
      ['M', 'Abrir o cerrar el menú de acciones'],
      ['1 – 9', 'En el menú: pedir esa acción'],
      ['j / k', 'En el menú: la siguiente / anterior (también ↓ ↑, y ↵ la pide)'],
      ['Ctrl ↵', 'En el diálogo de la acción: comentar'],
    ],
  ],
  [`En Issue o ${capital(w.change.one)}`, [['c', 'Escribir un comentario al pie de la conversación (Ctrl ↵ lo manda, Esc sale del cuadro)']]],
  [
    'En Archivos',
    [
      ['\\', 'Mostrar u ocultar los archivos'],
      ['v', 'Marcar el archivo como visto'],
      ['n / p', 'El siguiente hallazgo sin resolver / el anterior'],
      ['r', `Revisión, en ${w.change.many} de personas`],
      ['Esc', 'Cerrar el hallazgo'],
    ],
  ],
  [
    'General',
    [
      ['[', 'Plegar o desplegar la barra lateral'],
      ['.', 'Mostrar u ocultar el chat'],
      ['?', 'Esta ayuda'],
      ['Esc', 'Cerrar lo que esté abierto'],
    ],
  ],
];
const Keys = ({ k }: { k: string }) => <>{k.split(' ').flatMap((x, i) => [i ? ' ' : null, /^[/–]$/.test(x) ? x : <kbd key={i}>{x}</kbd>])}</>;

export function KeysHelp() {
  const w = useCommonWords();
  if (!S.keysHelp) return null;
  return createPortal(
    <div
      id="keys-help"
      className="scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) toggleKeysHelp();
      }}
    >
      <div className="dlg keys-dlg" role="dialog" aria-modal="true" aria-labelledby="keys-t">
        <h2 id="keys-t">Atajos</h2>
        {keysHelp(w).map(([h, rows]) => (
          <KeysGroup key={h} h={h} rows={rows} />
        ))}
      </div>
    </div>,
    document.body,
  );
}
const KeysGroup = ({ h, rows }: { h: string; rows: Array<[string, string]> }) => (
  <>
    <h3>{h}</h3>
    <dl>
      {rows.map(([k, what]) => (
        <KeysRow key={k + what} k={k} what={what} />
      ))}
    </dl>
  </>
);
const KeysRow = ({ k, what }: { k: string; what: string }) => (
  <>
    <dt>
      <Keys k={k} />
    </dt>
    <dd>{what}</dd>
  </>
);

// A new issue (NewIssue.tsx), when someone asks for one.
export function NewIssueLayer() {
  if (!S.newIssue) return null;

  return (
    <Suspense fallback={null}>
      <NewIssue />
    </Suspense>
  );
}

// Explorar ahora (pages/explorations/ExploreNow.tsx), on its own: the app's
// page and its exploration PR's head open it.
export function ExploreNowLayer() {
  if (!S.xnow) return null;
  return createPortal(
    <div id="xlayer">
      <Suspense fallback={null}>
        <ExploreNow repo={S.xnow.repo} app={S.xnow.app} onClose={closeExploreNow} />
      </Suspense>
    </div>,
    document.body,
  );
}
