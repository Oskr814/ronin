import type { ReactNode } from 'react';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { SourceSwitch } from '../LiveFiles.js';
import type { PrFile } from '../diff.js';
import type { PrFiles } from '../model.js';
import { prefs, saveDiffMode } from '../prefs.js';
import { measureToolbar } from '../toolbarHeight.js';
import type { Present } from '../usePresent.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { PresentButton } from './PresentButton.js';
import { CommitPicker } from './CommitPicker.js';
import { TreeButton } from './TreeButton.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';

interface Props {
  item: SnapshotItem;
  data: PrFiles;
  files: PrFile[];
  // How many of them have their diff shown: fewer with «Con ronin» chosen in the tree.
  shown: number;
  tree: boolean;
  setTree(on: boolean): void;
  // The PR's findings still to resolve (#1149): a badge on the tree's button.
  findings: number;
  present: Present;
  // ronin's PR whose internal review is still to come: its presentation comes after it (#917).
  presentAfterReview: boolean;
  // What was asked of ronin in the PR (#960), and whether its list is open.
  ronin: number;
  roninOpen: boolean;
  toggleRonin(): void;
  // How many files were marked viewed; null where the integration doesn't keep it (#970).
  seen: number | null;
  canAsk: boolean;
  // What the person's review carries, or how to start one.
  review: ReactNode;
  // Commits that arrived while the page is shown (#955): what they are, and how to show them.
  arrived: { title: string; reload(): void } | null;
  redraw(): void;
}

const RELOAD = (
  <svg
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);

// Above the diffs: the tree's button, which commits (#946), where the files come from,
// unified or side by side, asking ronin to present it, what was asked of ronin, the count, the review,
// how many files were viewed, and Recargar when commits arrived.
export function Toolbar({
  item,
  data,
  files,
  shown,
  tree,
  setTree,
  findings,
  present,
  presentAfterReview,
  ronin,
  roninOpen,
  toggleRonin,
  seen,
  canAsk,
  review,
  arrived,
  redraw,
}: Props) {
  const add = files.reduce((s, f) => s + f.additions, 0);
  const del = files.reduce((s, f) => s + f.deletions, 0);
  const url = /^[\w.-]+\/[\w.-]+$/.test(item.repo) && data.pr ? githubWebUrl(`${item.repo}/pull/${data.pr}`) : null;
  const setMode = (m: 'unified' | 'split') => {
    saveDiffMode(m);
    redraw();
  };

  return (
    <div className="ftool" ref={measureToolbar}>
      <TreeButton tree={tree} setTree={setTree} findings={findings} />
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
        stale={present.stale}
        canAsk={canAsk}
        asking={present.asking}
        afterReview={presentAfterReview}
        ask={(again) => void present.ask(again)}
      />
      {ronin > 0 && (
        <button type="button" className="btn-s rn-btn" aria-pressed={roninOpen} title="Lo que se le preguntó o pidió a ronin" onClick={toggleRonin}>
          ronin · {ronin}
        </button>
      )}
      <span>
        {shown < files.length ? `${shown} de ${files.length}` : files.length} {files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
        <span className="addel">
          <span className="a">+{add}</span> <span className="d">−{del}</span>
        </span>
      </span>
      {data.error && <span className="bad">GitHub no respondió: {data.error}</span>}
      <span className="m hint-c">Clic en un número de línea para comentarla</span>
      {review}
      {seen !== null && (
        <span
          className={`seen-c${seen === files.length ? ' done' : ''}`}
          title={seen === files.length ? 'Todos los archivos vistos' : `Faltan ${files.length - seen}`}
        >
          <ProgressRing done={seen} total={files.length} />
          {seen} / {files.length} vistos
        </span>
      )}
      {arrived && (
        <button type="button" className="btn-s reload" title={arrived.title} onClick={arrived.reload}>
          {RELOAD}
          Recargar
        </button>
      )}
      {url && (
        <a className="gh" href={`${url}/files`} target="_blank" rel="noopener">
          En GitHub ↗
        </a>
      )}
    </div>
  );
}
