import { arrow, changing, type Ctx } from './ctx.js';
import { Markdown } from './Markdown.js';

// The description: shown, or a textarea while editing it.
export function Text({ c, k, id, label, body }: { c: Ctx; k: string; id: string; label: string; body: string }) {
  const open = c.cites.open[k];
  if (!changing(c, id))
    return (
      <>
        <button className="reu-x" onClick={() => c.cites.toggle(k)}>
          {arrow(open)} {label}
        </button>
        {open && <Markdown text={body} repo={c.d.repo} />}
      </>
    );
  return (
    <>
      <button className="reu-x" onClick={() => c.cites.toggle(k)}>
        {arrow(open)} {label}
        {c.f.body[id] !== undefined ? ' · editada' : ''}
      </button>
      {open && <textarea className="reu-ta" rows={8} value={c.f.body[id] ?? body} onChange={(e) => c.setField('body', id, e.target.value)} />}
    </>
  );
}
