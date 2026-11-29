import { changing, type Ctx } from './ctx.js';

export function Check({ c, id, label }: { c: Ctx; id: string; label: string }) {
  if (!changing(c, id)) return null;
  return <input type="checkbox" className="reu-chk" checked={Boolean(c.f.on[id])} aria-label={label} onChange={(e) => c.setOn(id, e.target.checked)} />;
}
