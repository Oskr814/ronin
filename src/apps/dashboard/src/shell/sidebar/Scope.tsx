import { LinearIcon } from '@apps/dashboard/src/lib/github.js';
import { changed, linearRepos, S, saveScope } from '../state.js';

export const cycleName = (c: { name?: string; number: number }) => c.name || `Ciclo ${c.number}`;

// Linear's filter: the current cycle or everything, and a project. Only for
// repos with a Linear key; the cycle is the first one's.
export function Scope() {
  const linear = linearRepos();
  if (S.page === 'ajustes' || !linear.length) return <div className="scope" id="scope" hidden />;
  const snap = S.snap!;
  const cycle = linear.find((l) => l.cycle)?.cycle;
  if (!cycle && S.scope === 'cycle') S.scope = 'all';
  const inCycle = snap.items.filter((item) => item.linear?.cycle?.current).length;
  const projects = new Map<string, string>();
  for (const item of snap.items) if (item.linear?.project) projects.set(item.linear.project.id, item.linear.project.name);
  if (S.project && !projects.has(S.project)) projects.set(S.project, 'Proyecto filtrado');
  const scope = (to: 'cycle' | 'all') => () => {
    S.scope = to;
    saveScope();
    changed();
  };
  return (
    <div className="scope" id="scope">
      <div className="lbl">
        <LinearIcon /> Linear{linear[0].workspace ? ` · ${linear[0].workspace}` : ''}
        {linear.some((l) => l.error) ? (
          <>
            {' '}
            · <span className="bad">no se pudo leer</span>
          </>
        ) : (
          ''
        )}
      </div>
      {cycle ? (
        <div className="seg">
          <button data-scope="cycle" aria-pressed={S.scope === 'cycle'} onClick={scope('cycle')}>
            {cycleName(cycle)} · {inCycle}
          </button>
          <button data-scope="all" aria-pressed={S.scope !== 'cycle'} onClick={scope('all')}>
            Todos
          </button>
        </div>
      ) : null}
      <select
        id="proj"
        aria-label="Proyecto de Linear"
        value={S.project}
        onChange={(e) => {
          S.project = e.target.value;
          saveScope();
          changed();
        }}
      >
        <option value="">Todos los proyectos</option>
        {[...projects]
          .sort((a, b) => a[1].localeCompare(b[1], 'es'))
          .map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
      </select>
    </div>
  );
}
