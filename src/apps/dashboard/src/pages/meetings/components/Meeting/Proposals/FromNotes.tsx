import { noteLines } from '@apps/dashboard/src/pages/meetings/model.js';
import { arrow, type Ctx } from './ctx.js';

export function FromNotes({ c, k, cites }: { c: Ctx; k: string; cites: number[] }) {
  if (!cites.length) return null;
  const lines = noteLines(c.d.text);
  const open = c.cites.open[k];
  return (
    <>
      <button className="reu-x" onClick={() => c.cites.toggle(k)}>
        {arrow(open)} De las notas{cites.length > 1 ? ` (${cites.length})` : ''}
      </button>
      {open &&
        cites.map((n, i) => (
          <blockquote key={i} className="reu-q">
            {lines[n - 1] ?? ''}
            <button className="reu-src-l" onClick={() => c.cites.toLine(n)}>
              línea {n} en las notas
            </button>
          </blockquote>
        ))}
    </>
  );
}
