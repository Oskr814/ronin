import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Ctx } from './ctx.js';

// What became of it, once approved.
export function Result({ c, id }: { c: Ctx; id: string }) {
  const shell = useShell();
  const { d } = c;
  const r = d.results[id];
  if (!r) return null;
  if (!r.ok) return <div className="reu-res bad">No se pudo crear: {r.error}</div>;
  // A GitHub issue's number, or an issue's key in another tracker (#501, B7f).
  const name = r.number ? `#${r.number}` : (r.key ?? '');
  const label = r.projectId ? 'Proyecto creado en Linear' : d.proposals!.comments.some((x) => x.id === id) ? `Comentado en ${name}` : `Creado ${name}`;
  const href = typeof r.url === 'string' && /^https:\/\/(github\.com|linear\.app)\//.test(r.url) ? r.url : null;
  return (
    <div className="reu-res ok">
      ✓ {label}
      {href && (
        <>
          {' '}
          <a href={href} target="_blank" rel="noopener">
            abrir ↗
          </a>
        </>
      )}
      {r.number && !r.projectId ? (
        <>
          {' '}
          <button className="link" onClick={() => shell.openItem(`${d.repo}#${r.number}`)}>
            en el tablero
          </button>
        </>
      ) : null}
      <span className="m"> · {r.by}</span>
    </div>
  );
}
