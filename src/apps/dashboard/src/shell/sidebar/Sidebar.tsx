import { useCommonWords } from '../hooks.js';
import { changed, S } from '../state.js';
import { WorkspaceMenu } from '../WorkspaceMenu.js';
import { Quick } from './Quick.js';
import { Rail } from './Rail.js';
import { Scope } from './Scope.js';
import { Tree } from './Tree.js';

// The sidebar: where to go (Hoy, what runs, the queue, the pages), Linear's
// filter, and the work, repo by repo. Ajustes has its own. Folded (#1077),
// the rail takes its place; a phone has no rail, and shows all of it (app.css).

export function Sidebar() {
  const w = useCommonWords();
  return (
    <aside className="side" aria-label="Trabajo de ronin">
      <WorkspaceMenu />
      <label className="search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          id="q"
          placeholder={`Buscar (título, código, enlace o ${w.change.one})`}
          aria-label="Buscar"
          value={S.q}
          onChange={(e) => {
            S.q = e.target.value;
            changed();
          }}
          // Enter opens the first one found (#954): a project pasted by its link, an issue by its code.
          onKeyDown={(e) => {
            if (e.key === 'Enter' && S.q.trim()) document.querySelector<HTMLButtonElement>('#tree button.item')?.click();
          }}
        />
      </label>
      <Quick />
      <Scope />
      <Tree />
      {S.rail && <Rail />}
    </aside>
  );
}
