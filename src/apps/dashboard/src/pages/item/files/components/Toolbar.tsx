import type { ReactNode } from 'react';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { SourceSwitch } from '../LiveFiles.js';
import type { PrFile } from '../diff.js';
import type { PrFiles } from '../model.js';
import { prefs, saveDiffMode } from '../prefs.js';
import type { Tour } from '../useTour.js';
import { PresentButton } from './PresentButton.js';

interface Props {
  item: SnapshotItem;
  data: PrFiles;
  files: PrFile[];
  tree: boolean;
  setTree(on: boolean): void;
  t: Tour;
  canAsk: boolean;
  // What the person's review carries, or how to start one.
  review: ReactNode;
  redraw(): void;
}

// Above the diffs: the tree's button on a phone, where the files come from,
// unified or side by side, the presentation, the count, and the review.
export function Toolbar({ item, data, files, tree, setTree, t, canAsk, review, redraw }: Props) {
  const add = files.reduce((s, f) => s + f.additions, 0);
  const del = files.reduce((s, f) => s + f.deletions, 0);
  const url = /^[\w.-]+\/[\w.-]+$/.test(item.repo) && data.pr ? `https://github.com/${item.repo}/pull/${data.pr}` : null;
  const setMode = (m: 'unified' | 'split') => {
    saveDiffMode(m);
    redraw();
  };

  return (
    <div className="ftool">
      <button className="btn-s ftreebtn" onClick={() => setTree(!tree)}>
        Archivos ▾
      </button>
      <SourceSwitch item={item} prCount={files.length} />
      <span className="seg">
        <button aria-pressed={prefs.mode === 'unified'} onClick={() => setMode('unified')}>
          Unificado
        </button>
        <button aria-pressed={prefs.mode === 'split'} onClick={() => setMode('split')}>
          Lado a lado
        </button>
      </span>
      <PresentButton
        repo={item.repo}
        row={t.prow}
        stale={t.stale}
        presenting={t.presenting}
        canAsk={canAsk}
        asking={t.asking}
        start={t.startTour}
        ask={() => void t.ask(t.prow?.status === 'ready')}
        stop={t.stopTour}
      />
      <span>
        {files.length} {files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
        <span className="addel">
          <span className="a">+{add}</span> <span className="d">−{del}</span>
        </span>
      </span>
      {data.error && <span className="bad">GitHub no respondió: {data.error}</span>}
      <span className="m hint-c">Clic en un número de línea para comentarla</span>
      {review}
      {url && (
        <a className="gh" href={`${url}/files`} target="_blank" rel="noopener">
          En GitHub ↗
        </a>
      )}
    </div>
  );
}
