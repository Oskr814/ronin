import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { type ExplorationRow, useWords } from '../hooks.js';
import { openExploration, repoShort, S, xplCounts } from '../state.js';

// An app a repo explores (#155): exploring it now, findings to decide on, or nothing pending.
export function XplRow({ r }: { r: ExplorationRow }) {
  const w = useWords()(r.repo);
  const c = xplCounts(r);
  const current = S.page === 'exploracion' && S.xpl.repo === r.repo && S.xpl.app === r.app;
  // Open, its page says it's exploring: the row doesn't spin too (#519).
  const tone = r.running ? (current ? 'run' : 'live') : c?.decidir ? 'warn' : c?.esperando ? 'run' : 'idle';
  const sub = r.running
    ? `explorando${r.running.fn ? ` ${r.running.fn}` : ''}`
    : !r.pr
      ? `sin ${w.change.one} de exploración`
      : c
        ? c.decidir
          ? `${c.decidir} ${c.decidir === 1 ? 'ficha' : 'fichas'} por decidir`
          : c.esperando
            ? 'esperando respuesta'
            : 'nada por decidir'
        : `${w.change.one} ${w.change.ref(r.pr.number)}`;
  return (
    <button className="item" data-xpl={`${r.repo}|${r.app}`} aria-current={current} onClick={() => openExploration(r.repo, r.app)}>
      <Dot cls={tone} />
      <span className="t">{r.app}</span>
      <span className="age">{r.pr ? w.change.ref(r.pr.number) : ''}</span>
      <span className="sub">
        {repoShort(r.repo)}, {sub}
      </span>
    </button>
  );
}
