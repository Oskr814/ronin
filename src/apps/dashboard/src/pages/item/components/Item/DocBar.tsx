import { useQuery } from '@tanstack/react-query';
import { useSpec } from '@apps/dashboard/src/lib/spec.js';
import { showDoc, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { short } from '@ui/time.js';
import { previewDot } from '@apps/dashboard/src/lib/item.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { workDoc } from '@apps/dashboard/src/pages/item/Doc.js';
import { useExploration } from '@apps/dashboard/src/pages/item/fichas.js';
import { runEntries, runsOf, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { keptCount, unsentCount, usePrChanges } from '@apps/dashboard/src/pages/item/files/changes.js';

// The item's tabs, with what each has, the keys they take and when GitHub was read.
export function DocBar({ v }: { v: ItemPage }) {
  const shell = useShell();
  const session = useSession();
  const d = v.detail!.data!;
  const fichas = useExploration(v.item.id, Boolean(d.exploration)).data?.fichas.length ?? null;
  const { data: commands } = useQuery({ queryKey: commandsKey(v.item.id), queryFn: async () => itemCommands(v.item.id), enabled: false });
  const { data: spec } = useSpec(v.item.id, Boolean(v.item.spec));
  const cur = v.doc;
  // ronin's commits not sent yet, or kept apart (#1028): on Archivos, as git marks them.
  const changes = usePrChanges(v.item.id, d.pr?.state === 'OPEN').data;
  const ahead = unsentCount(changes) || keptCount(changes);
  const count = (k: string) => {
    const doc = k === 'issue' ? (d.issue ?? workDoc(d.work)) : k === 'pr' ? d.pr : undefined;
    return doc ? doc.comments.length + (doc.reviews?.length ?? 0) + (doc.threads?.length ?? 0) : 0;
  };
  // The conversation's size, how many runs, findings or files (the PR says
  // how many before they're read), and whether the preview is up (#656).
  const counter = (k: string) => {
    if (k === 'corridas' && !v.exploration) {
      const runs = runEntries(runsOf(v)).length;
      return runs ? <span className="c">{runs}</span> : null;
    }
    if (k === 'preview') {
      const dot = previewDot(v.item, commands ?? []);
      return <span className={`dot ${dot.cls}`} aria-hidden="true" title={`Preview ${dot.label}`} />;
    }
    const n =
      k === 'issue' || k === 'pr' ? count(k) || null : k === 'fichas' ? fichas : k === 'files' ? (v.files.data?.count ?? d.pr?.changedFiles ?? null) : null;
    // What a live edit session has unsaved (#752), next to the PR's.
    const live = k === 'files' ? v.item.preview?.live?.files : undefined;
    // A spec's draft (#772): its files aren't in a pull request yet.
    if (k === 'files' && !d.pr && v.item.spec)
      return (
        <>
          {spec?.session?.files.length ? <span className="c">{spec.session.files.length}</span> : null}
          <span className="c drf">borrador</span>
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
        {k === 'files' && ahead > 0 && (
          <span className="ahead" title={unsentCount(changes) ? `Commits de ronin sin enviar: ${ahead}` : `Commits de ronin apartados en otra rama: ${ahead}`}>
            ↑{ahead}
          </span>
        )}
      </>
    );
  };
  const hint =
    cur === 'fichas' ? (
      <>
        <kbd>j</kbd> <kbd>k</kbd> otra ficha
      </>
    ) : cur === 'files' && v.item.spec && !d.pr ? (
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
        <button key={k} className="doctab" role="tab" aria-selected={k === cur} onClick={() => showDoc(v.item.id, k)}>
          {label}
          {counter(k)}
        </button>
      ))}
      <span className="keys">
        <kbd>1</kbd>–<kbd>{v.tabs.length}</kbd> pestaña · {hint}{' '}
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
