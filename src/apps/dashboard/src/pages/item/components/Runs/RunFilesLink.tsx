import { showDoc, showRun, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { chooseRun } from '@apps/dashboard/src/pages/item/files/run-source.js';

// From a run going on to what it has changed so far, in Archivos (#1345).
export function RunFilesLink({ v, runId }: { v: ItemView; runId: string }) {
  const read = v.runFiles;
  if (read?.run?.runId !== runId || !v.tabs.some(([k]) => k === 'files')) return null;

  const n = read.files.length;
  const sum = (of: 'additions' | 'deletions') => read.files.reduce((total, f) => total + f[of], 0);
  const open = () => {
    chooseRun(v.item.id, 'run');
    showRun(v.item.id, v.runIdx, 'ficha');
    showDoc(v.item.id, 'files');
  };

  return (
    <button type="button" className="run-files" onClick={open}>
      {n ? (
        <>
          {n} {n === 1 ? 'archivo' : 'archivos'}{' '}
          <span className="addel">
            <span className="a">+{sum('additions')}</span> <span className="d">−{sum('deletions')}</span>
          </span>{' '}
          →
        </>
      ) : (
        'Sin archivos todavía →'
      )}
    </button>
  );
}
