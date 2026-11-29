import type { RequestMetrics as Data } from '@apps/dashboard/src/api.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { duration } from '@apps/dashboard/src/pages/metrics/format.js';
import { WHOSE } from './whose.js';

// Each stretch with its median and its p90. Minutes and weeks share the
// bars, so their length goes by the square root: a short one still shows.
export function Times({ m }: { m: Data }) {
  const shown = m.times.filter((x) => x.count);
  const max = Math.sqrt(Math.max(...shown.map((x) => x.p90 ?? 0), 1));
  const w = (v: number | null) => (Math.sqrt(v ?? 0) / max) * 100;
  if (!shown.length) return <p className="m">Ningún pedido avanzó en este período.</p>;
  return (
    <>
      {shown.map((x) => (
        <div
          key={x.key}
          className="mt-hbar mt-tramo"
          {...tip(
            `${x.label}: ${x.count} ${x.count === 1 ? 'pedido' : 'pedidos'}\nmediana ${duration(x.median)} · 9 de cada 10 en menos de ${duration(x.p90)}`,
          )}
        >
          <span className="t">
            <i style={{ background: WHOSE[x.whose][1] }} />
            {x.label}
          </span>
          <span className="b">
            <i style={{ width: `${w(x.median)}%`, background: WHOSE[x.whose][1] }} />
            <i className="p90" style={{ width: `${w(x.p90) - w(x.median)}%`, background: WHOSE[x.whose][1] }} />
          </span>
          <span className="n">
            {duration(x.median)} · {duration(x.p90)}
          </span>
        </div>
      ))}
    </>
  );
}
