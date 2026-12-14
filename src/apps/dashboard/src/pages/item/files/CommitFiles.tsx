import { ago } from '@ui/time.js';
import { useWords, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { DraftFiles, type DraftFile } from './LiveFiles.js';
import { CommitPicker } from './components/CommitPicker.js';
import { chooseCommit, placeOf, rangeCommits, UNSENT, useCommitFiles, type CommitsView } from './commits.js';

// Archivos on one of the PR's commits, on what came since the person's last
// visit (#955), or on the changes asked of ronin not sent yet (#946): read only, as a live session's (#752). A commit's lines
// aren't the head's, where a comment goes; the unsent ones aren't on GitHub.

const asDraft = (f: { path: string; status: string; additions: number; deletions: number; patch?: string }): DraftFile => ({
  path: f.path,
  status: f.status === 'added' || f.status === 'removed' ? f.status : 'modified',
  additions: f.additions,
  deletions: f.deletions,
  ...(f.patch ? { patch: f.patch } : {}),
});

function CommitBar({ item, view, refName }: { item: SnapshotItem; view: CommitsView; refName: string }) {
  const w = useWords()(item.repo);
  const go = (to: string | null) => {
    chooseCommit(item.id, to);
    const diffs = document.getElementById('fdiffs');
    if (diffs) diffs.scrollTop = 0;
  };

  if (refName === UNSENT)
    return (
      <div className="cmt-bar">
        <span className="chip warn">sin enviar</span>
        <span className="subj">Los {view.unsent.length} cambios pedidos a ronin</span>
        <button type="button" className="btn-s" onClick={() => go(null)}>
          Ver todos
        </button>
        <p className="note">No están en {w.change.the}: no se comentan.</p>
      </div>
    );

  // What came since the person's last visit (#955).
  const since = rangeCommits(view, refName);
  if (since)
    return (
      <div className="cmt-bar">
        <span className="subj">Desde tu última visita</span>
        <span className="who">{since.length === 1 ? '1 commit' : `${since.length} commits`}</span>
        <button type="button" className="btn-s" onClick={() => go(null)}>
          Ver todos
        </button>
        <p className="note">Para comentar, en «Todos los commits».</p>
      </div>
    );

  const { unsent, list, at } = placeOf(view, refName);
  const unsentOne = unsent ? view.unsent[at] : null;
  const pushedOne = unsent ? null : view.commits[at];
  const prev = list[at - 1];
  const next = list[at + 1];

  return (
    <div className="cmt-bar">
      {unsentOne && <span className="chip warn">sin enviar</span>}
      <span className="mono">{refName.slice(0, 7)}</span>
      <span className="subj" title={unsentOne?.subject ?? pushedOne?.subject}>
        {unsentOne?.subject ?? pushedOne?.subject}
      </span>
      <span className="who">
        {unsentOne
          ? `pedido por ${unsentOne.by} · ${ago(unsentOne.at)}`
          : [pushedOne?.author, pushedOne?.date && ago(pushedOne.date)].filter(Boolean).join(' · ')}
      </span>
      <button type="button" className="btn-s" disabled={!prev} onClick={() => prev && go(prev.sha)}>
        ← Anterior
      </button>
      <button type="button" className="btn-s" disabled={!next} onClick={() => next && go(next.sha)}>
        Siguiente →
      </button>
      <button type="button" className="btn-s" onClick={() => go(null)}>
        Ver todos
      </button>
      <p className="note">{unsentOne ? `No está en ${w.change.the}: no se comenta.` : 'Para comentar, en «Todos los commits».'}</p>
    </div>
  );
}

export function CommitFiles({ item, view, refName }: { item: SnapshotItem; view: CommitsView; refName: string }) {
  const q = useCommitFiles(item.id, refName);
  const files = (q.data ?? []).map(asDraft);

  return (
    <DraftFiles
      item={item}
      anchor={`files-commit-${refName}`}
      base={refName.split('..').at(-1)!}
      loading={q.isLoading}
      empty={
        q.error
          ? `No se pudo leer ${rangeCommits(view, refName) ? 'lo que cambió' : 'el commit'}: ${q.error.message}`
          : rangeCommits(view, refName)
            ? 'Esos commits no cambian ningún archivo.'
            : 'El commit no cambia ningún archivo.'
      }
      files={files}
      tool={<CommitPicker item={item.id} repo={item.repo} />}
      band={<CommitBar item={item} view={view} refName={refName} />}
    />
  );
}
