import type { ReactNode } from 'react';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { SourceSwitch } from '../LiveFiles.js';
import type { PrFile } from '../diff.js';
import type { PrFiles } from '../model.js';
import { prefs, saveDiffMode } from '../prefs.js';
import type { Present } from '../usePresent.js';
import { PresentButton } from './PresentButton.js';
import { CHANGES_PANEL } from './ChangesPanel.js';
import { CommitPicker } from './CommitPicker.js';

interface Props {
  item: SnapshotItem;
  data: PrFiles;
  files: PrFile[];
  tree: boolean;
  setTree(on: boolean): void;
  present: Present;
  // ronin's PR whose internal review is still to come: its presentation comes after it (#917).
  presentAfterReview: boolean;
  // The changes asked of ronin that aren't sent yet (#898, part 6).
  changes: number;
  canAsk: boolean;
  // What the person's review carries, or how to start one.
  review: ReactNode;
  redraw(): void;
}

// Above the diffs: the tree's button on a phone, which commits (#946), where the files come from,
// unified or side by side, the presentation, the count, and the review.
export function Toolbar({ item, data, files, tree, setTree, present, presentAfterReview, changes, canAsk, review, redraw }: Props) {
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
      <CommitPicker item={item.id} repo={item.repo} />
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
        row={present.row}
        open={present.shown}
        canAsk={canAsk}
        asking={present.asking}
        afterReview={presentAfterReview}
        ask={() => void present.ask()}
        toggle={() => present.setOpen(!present.shown)}
      />
      {changes > 0 && (
        <button className="btn-s" onClick={() => document.getElementById(CHANGES_PANEL)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
          Cambios pedidos · {changes}
        </button>
      )}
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
