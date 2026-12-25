import { Fragment } from 'react';
import { isLocalSpec, specOwnFiles } from '@apps/dashboard/src/lib/item.js';
import { useSpec } from '@apps/dashboard/src/lib/spec.js';
import { showDoc, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { short } from '@ui/time.js';
import { workDoc } from '@apps/dashboard/src/pages/item/Doc.js';
import { useExploration } from '@apps/dashboard/src/pages/item/findingCards.js';
import { useRunSource } from '@apps/dashboard/src/pages/item/files/run-source.js';
import { runEntries, runsOf, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { keptCount, unsentCount, usePrChanges } from '@apps/dashboard/src/pages/item/files/changes.js';
import { chooseCommit, UNSENT } from '@apps/dashboard/src/pages/item/files/commits.js';

// The item's tabs, with what each has, the keys they take and when GitHub was read.
export function DocBar({ v }: { v: ItemPage }) {
  const shell = useShell();
  const session = useSession();
  const d = v.detail!.data!;
  const fichas = useExploration(v.item.id, Boolean(d.exploration)).data?.fichas.length ?? null;
  const { data: spec } = useSpec(v.item.id, Boolean(v.item.spec) || isLocalSpec(d));
  const cur = v.doc;
  // ronin's commits not sent yet, or kept apart (#1028): on Archivos, as git marks them.
  const changes = usePrChanges(v.item.id, d.pr?.state === 'OPEN').data;
  const unsent = unsentCount(changes);
  const kept = unsent ? 0 : keptCount(changes);
  const count = (k: string) => {
    const doc = k === 'issue' ? (d.issue ?? workDoc(d.work)) : k === 'pr' ? d.pr : undefined;
    return doc ? doc.comments.length + (doc.reviews?.length ?? 0) + (doc.threads?.length ?? 0) : 0;
  };
  // The conversation's size, how many runs, findings or files (the PR says
  // how many before they're read).
  const run = useRunSource(v);
  const counter = (k: string) => {
    if (k === 'files' && run.phase === 'live')
      return (
        <span className="c lv-c" title="Archivos que cambió la corrida en marcha">
          {v.runFiles!.files.length}
        </span>
      );
    if (k === 'corridas' && !v.exploration) {
      const runs = runEntries(runsOf(v)).length;
      return runs ? <span className="c">{runs}</span> : null;
    }
    const n =
      k === 'issue' || k === 'pr' ? count(k) || null : k === 'fichas' ? fichas : k === 'files' ? (v.files.data?.count ?? d.pr?.changedFiles ?? null) : null;
    // What a live edit session has unsaved (#752), next to the PR's.
    const live = k === 'files' ? v.item.preview?.live?.files : undefined;
    // A spec's draft (#772): its files aren't in a pull request yet. One in ronin (#1141) never is: approved, it isn't a draft.
    if (k === 'files' && ((!d.pr && v.item.spec) || specOwnFiles(v.item, d)))
      return (
        <>
          {spec?.session?.files.length ? <span className="c">{spec.session.files.length}</span> : null}
          {!spec?.session?.approvedAt && <span className="c drf">borrador</span>}
        </>
      );
    return (
      <>
        {n !== null && <span className="c">{n}</span>}
        {live ? (
          <span className="c lv-c" title="Sin guardar en la sesión en vivo">
            +{live}
          </span>
        ) : null}
        {k === 'files' && kept > 0 && (
          <span className="ahead" title={`Commits del agente apartados en otra rama: ${kept}`}>
            ↑{kept}
          </span>
        )}
      </>
    );
  };
  const hint =
    cur === 'files' && run.shown ? null : cur === 'fichas' ? (
      <>
        <kbd>j</kbd> <kbd>k</kbd> otra ficha
      </>
    ) : cur === 'files' && ((v.item.spec && !d.pr) || specOwnFiles(v.item, d)) ? (
      <>
        <kbd>j</kbd> <kbd>k</kbd> otro archivo
      </>
    ) : cur === 'files' ? (
      <>
        <kbd>j</kbd> <kbd>k</kbd> otro archivo · <kbd>v</kbd> visto
        {!v.draftReview && !v.files.pending.length ? (
          ''
        ) : (
          <>
            {' '}
            · <kbd>r</kbd> revisión
          </>
        )}
      </>
    ) : (
      <>
        <kbd>j</kbd> <kbd>k</kbd> sección o comentario
        {session.can(v.item.repo, 'acciones') && (
          <>
            {' '}
            · <kbd>c</kbd> comentar
          </>
        )}
      </>
    );
  return (
    <div className="doctabs" role="tablist">
      {v.tabs.map(([k, label]) => (
        <Fragment key={k}>
          <button className="doctab" role="tab" aria-selected={k === cur} onClick={() => showDoc(v.item.id, k)}>
            {label}
            {counter(k)}
          </button>
          {k === 'files' && unsent > 0 && (
            // Beside its tab, not in it: it opens Archivos on them.
            <button
              type="button"
              className="ahead tab-ahead"
              title={unsent === 1 ? 'Ver el cambio sin enviar' : `Ver los ${unsent} cambios sin enviar`}
              onClick={() => {
                chooseCommit(v.item.id, UNSENT, null);
                showDoc(v.item.id, 'files');
              }}
            >
              ↑{unsent}
            </button>
          )}
        </Fragment>
      ))}
      <span className="keys">
        <kbd>1</kbd>–<kbd>{v.tabs.length}</kbd> pestaña {hint && <>· {hint}</>}{' '}
        <button className="kh" title="Atajos (?)" aria-label="Atajos" onClick={() => shell.keysHelp()}>
          ?
        </button>
      </span>
      <span className="src">
        {d.error && (
          <>
            <span className="bad">GitHub no respondió: {d.error}</span>,{' '}
          </>
        )}
        {d.fetchedAt ? `leído hace ${short(Date.now() - Date.parse(d.fetchedAt))}` : ''}
      </span>
    </div>
  );
}
