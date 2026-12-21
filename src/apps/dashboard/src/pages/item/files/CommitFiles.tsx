import { useEffect } from 'react';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { DraftFiles, type DraftFile } from './LiveFiles.js';
import { CommitPicker } from './components/CommitPicker.js';
import { UnsentActions } from './components/UnsentActions.js';
import { chooseCommit, placeOf, rangeCommits, UNSENT, useCommitFiles, type CommitsView } from './commits.js';

// Archivos on one of the PR's commits, on what came since the person's last
// visit (#955), or on the changes asked of ronin not sent yet (#946): read
// only, as a live session's (#752). A commit's lines aren't the head's,
// where a comment goes; the unsent ones aren't on GitHub.
// One bar on top (#1028), the toolbar's, which stays while scrolling: the
// menu, the one before and after, what it is, what's done with the unsent
// ones, and back to the whole PR (Volver or Esc).

const asDraft = (f: { path: string; status: string; additions: number; deletions: number; patch?: string }): DraftFile => ({
  path: f.path,
  status: f.status === 'added' || f.status === 'removed' ? f.status : 'modified',
  additions: f.additions,
  deletions: f.deletions,
  ...(f.patch ? { patch: f.patch } : {}),
});

function CommitNav({ item, view, refName }: { item: SnapshotItem; view: CommitsView; refName: string }) {
  const w = useWords()(item.repo);
  const go = (to: string | null) => {
    chooseCommit(item.id, to);
    const diffs = document.getElementById('fdiffs');
    if (diffs) diffs.scrollTop = 0;
  };
  // Esc: back to the whole PR, unless something open takes it first.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (e.key !== 'Escape' || e.defaultPrevented || at?.closest('input, textarea, select, [role="menu"], .chg-send')) return;

      chooseCommit(item.id, null);
    };
    document.addEventListener('keydown', key);

    return () => document.removeEventListener('keydown', key);
  }, [item.id]);
  // A word, not ✕: as tall as the buttons beside it (#1262).
  const back = (
    <button type="button" className="btn-s" title="Ver todos los commits (Esc)" onClick={() => go(null)}>
      Volver
    </button>
  );

  // The menu already says what it is: «Sin enviar · 2».
  if (refName === UNSENT)
    return (
      <>
        <span className="sp" title={`No están en ${w.change.the}: no se comentan.`} />
        <span className="cmt-end">
          <UnsentActions item={item.id} repo={item.repo} />
          {back}
        </span>
      </>
    );

  // What came since the person's last visit (#955): the menu names it.
  const since = rangeCommits(view, refName);
  if (since)
    return (
      <>
        <span className="subj" title="Para comentar, en «Todos los commits».">
          {since.length === 1 ? '1 commit' : `${since.length} commits`}
        </span>
        <span className="cmt-end">{back}</span>
      </>
    );

  const { unsent, list, at } = placeOf(view, refName);
  const unsentOne = unsent ? view.unsent[at] : null;
  const pushedOne = unsent ? null : view.commits[at];
  const prev = list[at - 1];
  const next = list[at + 1];
  const subject = unsentOne?.subject ?? pushedOne?.subject ?? '';
  const who = unsentOne ? `pedido por ${unsentOne.by}` : pushedOne?.author;

  return (
    <>
      <button type="button" className="btn-s ico" title="Anterior" aria-label="Anterior" disabled={!prev} onClick={() => prev && go(prev.sha)}>
        ←
      </button>
      <button type="button" className="btn-s ico" title="Siguiente" aria-label="Siguiente" disabled={!next} onClick={() => next && go(next.sha)}>
        →
      </button>
      {pushedOne && (
        <span className="cmt-where" title="Para comentar, en «Todos los commits».">
          en {w.change.the}
        </span>
      )}
      <span className="mono">{refName.slice(0, 7)}</span>
      <span
        className="subj"
        title={[subject, who, unsentOne ? `No está en ${w.change.the}: no se comenta.` : 'Para comentar, en «Todos los commits».'].filter(Boolean).join(' · ')}
      >
        {subject}
      </span>
      <span className="cmt-end">
        {unsentOne && <UnsentActions item={item.id} repo={item.repo} />}
        {back}
      </span>
    </>
  );
}

export function CommitFiles({ item, view, refName }: { item: SnapshotItem; view: CommitsView; refName: string }) {
  const q = useCommitFiles(item.id, refName);
  const files = (q.data ?? []).map(asDraft);
  const range = rangeCommits(view, refName);

  return (
    <DraftFiles
      item={item}
      anchor={`files-commit-${refName}`}
      base={refName.split('..').at(-1)!}
      loading={q.isLoading}
      empty={
        q.error
          ? `No se pudo leer ${range ? 'lo que cambió' : 'el commit'}: ${q.error.message}`
          : range
            ? 'Esos commits no cambian ningún archivo.'
            : 'El commit no cambia ningún archivo.'
      }
      files={files}
      tool={
        <div className="cmt-nav">
          <CommitPicker item={item.id} repo={item.repo} />
          <CommitNav item={item} view={view} refName={refName} />
        </div>
      }
    />
  );
}
