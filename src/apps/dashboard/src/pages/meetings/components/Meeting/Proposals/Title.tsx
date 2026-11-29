import { changing, type Ctx } from './ctx.js';

export function Title({ c, id, value, label }: { c: Ctx; id: string; value: string; label: string }) {
  if (!changing(c, id)) return <b>{value}</b>;
  return (
    <input className="reu-ti" maxLength={256} value={c.f.title[id] ?? value} aria-label={label} onChange={(e) => c.setField('title', id, e.target.value)} />
  );
}
