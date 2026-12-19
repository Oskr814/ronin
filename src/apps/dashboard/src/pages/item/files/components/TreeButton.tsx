import { useEffect } from 'react';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { shellLayer } from '@apps/dashboard/src/shell/hooks.js';
import { unresolved } from '../findings/model.js';

// Whether the tree of files is shown (#1077): hidden until asked for, so the
// diffs take the whole width, and the same in every view of Archivos.
export const useTree = () => useViewState('files:tree', false);

// The first thing in Archivos' toolbar, as in GitHub: shows or hides the
// files. So does the key \.
// With the findings still to resolve (#1149): the tree starts hidden, and the badge says there's something in it.
export function TreeButton({ tree, setTree, findings = 0 }: { tree: boolean; setTree(on: boolean): void; findings?: number }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '\\' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
      if (shellLayer() || document.getElementById('keys-help')) return;

      e.preventDefault();
      setTree(!tree);
    };
    document.addEventListener('keydown', onKey);

    return () => document.removeEventListener('keydown', onKey);
  }, [tree, setTree]);
  const label = tree ? 'Ocultar los archivos' : 'Mostrar los archivos';
  const count = findings > 0 ? ` · ${unresolved(findings)}` : '';

  return (
    <button
      type="button"
      className="tree-tg"
      aria-label={`${label}${count}`}
      aria-expanded={tree}
      aria-keyshortcuts="\"
      data-tip={`${label} \\${count}`}
      onClick={() => setTree(!tree)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 6h11M9 12h11M9 18h11" />
        <circle cx="4.5" cy="6" r="1" />
        <circle cx="4.5" cy="12" r="1" />
        <circle cx="4.5" cy="18" r="1" />
      </svg>
      {findings > 0 && (
        <span className="fx-n" aria-hidden="true">
          {findings}
        </span>
      )}
    </button>
  );
}
