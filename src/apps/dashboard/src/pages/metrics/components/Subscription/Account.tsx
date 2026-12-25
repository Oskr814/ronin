import type { ReactNode } from 'react';
import type { SubscriptionAccount } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { pct } from '@apps/dashboard/src/lib/format.js';
import { day, left, money, when } from '@apps/dashboard/src/pages/metrics/format.js';
import { USED } from './colors.js';
import { Shared } from './Shared.js';
import { Table } from './Table.js';
import { WeekChart } from './WeekChart.js';
import { WeeksChart } from './WeeksChart.js';

// Team and Enterprise are paid apart (#1050): no price to show.
const PAID_APART = ['team', 'enterprise'];

// `workspace`: the one the dashboard is in, whose Claude integration the account opens.
export function Account({ c, now, workspace }: { c: SubscriptionAccount; now: number; workspace: string }) {
  const shell = useShell();
  const w = c.week;
  const apart = PAID_APART.includes(c.plan.id);
  const price = c.plan.priceUsd !== null ? `${money(c.plan.priceUsd)} al mes` : apart ? 'se paga aparte' : 'sin precio';
  const tile = (label: string, value: ReactNode, detail: ReactNode) => (
    <div className="tile">
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      <div className="d">{detail}</div>
    </div>
  );
  const exhausts = w?.projection.exhaustsAt && Date.parse(w.projection.exhaustsAt) < Date.parse(w.resetsAt);
  const used = (
    <span>
      <i style={{ background: USED }} />
      Usado
    </span>
  );

  return (
    <section className="su-acc">
      <div className="su-h">
        <h2>{c.account}</h2>
        <span className="su-plan">
          Plan <b>{c.plan.name}</b> · {price}
          {c.repos.length ? ` · ${c.repos.join(', ')}` : ''}
        </span>
        <button className="link" onClick={() => shell.openSettings('workspaces', `${workspace}/claude`)}>
          Ver la cuenta
        </button>
      </div>
      <Shared s={c.sharedWith} />
      <div className="tiles su-tiles">
        {w
          ? tile(
              'Esta semana',
              pct(w.used),
              <>
                se reinicia en <b>{left(Date.parse(w.resetsAt) - now)}</b>
              </>,
            )
          : tile('Esta semana', '—', 'Sin mediciones esta semana: no hubo corridas con esta cuenta.')}
        {!w
          ? tile('Proyección', '—', '')
          : exhausts
            ? tile('Proyección', <span className="mt-warn">se agota</span>, `el ${when(w.projection.exhaustsAt!)}, a este ritmo`)
            : tile(
                'Proyección',
                pct(Math.min(w.projection.close, 1)),
                <>
                  al reiniciarse, a este ritmo · <b>{pct(Math.max(0, 1 - w.projection.close))}</b> sin usar
                </>,
              )}
        {c.utilization
          ? tile(
              'Aprovechamiento',
              pct(c.utilization.average),
              `de la cuota semanal, promedio de ${c.utilization.weeks === 1 ? 'la última semana' : `las últimas ${c.utilization.weeks} semanas`}`,
            )
          : tile(
              'Aprovechamiento',
              '—',
              w ? `Aparece cuando cierre la primera semana medida, el ${day(Date.parse(w.resetsAt))}.` : 'Aparece cuando cierre la primera semana medida.',
            )}
        {w
          ? tile(
              'Ventanas de 5 h',
              <>
                {w.fiveHour.over90}
                <small>de {w.fiveHour.windows}</small>
              </>,
              <>
                pasaron del 90 % esta semana ·{' '}
                {w.fiveHour.limitHits ? (
                  <>
                    <b>{w.fiveHour.limitHits}</b> {w.fiveHour.limitHits === 1 ? 'tope' : 'topes'}
                  </>
                ) : (
                  'ningún tope'
                )}
              </>,
            )
          : tile('Ventanas de 5 h', '—', '')}
      </div>
      <div className="mt-g2 su-g">
        {w ? (
          <section className="pd-card mt-card">
            <h3>
              Esta semana <span className="m">uso acumulado de la cuota semanal</span>
            </h3>
            <div className="mt-legend">
              {used}
              <span>
                <i className="ln" style={{ background: 'var(--ink-2)' }} />
                Proyección
              </span>
              <span>
                <i style={{ background: 'var(--hanko)', width: '2px' }} />
                Última medición
              </span>
            </div>
            <div className="mt-chart">
              <WeekChart c={c} />
            </div>
            <Table head={['Medición', 'Usado']} rows={[...w.series].reverse().map((p) => [when(p.at), pct(p.used)])} />
          </section>
        ) : (
          <section className="pd-card mt-card">
            <h3>Esta semana</h3>
            <p className="m">Sin mediciones esta semana.</p>
          </section>
        )}
        <section className="pd-card mt-card">
          <h3>
            Cómo cerró cada semana <span className="m">% de la cuota usado al reiniciarse</span>
          </h3>
          {c.weeks.length || w ? (
            <>
              <div className="mt-legend">
                {used}
                <span>
                  <i style={{ background: 'var(--raise)', boxShadow: 'inset 0 0 0 1px var(--rule)' }} />
                  Sin usar
                </span>
              </div>
              <div className="mt-chart">
                <WeeksChart c={c} />
              </div>
              <Table
                head={['Semana', 'Cierre', 'Sin usar']}
                rows={[...c.weeks].reverse().map((x) => [day(Date.parse(x.resetsAt) - 1), pct(x.close), pct(x.unused)])}
              />
            </>
          ) : null}
          {c.weeks.length ? null : <p className="mt-sub">Todavía no cerró ninguna semana medida: el historial empezó a guardarse con #233.</p>}
        </section>
      </div>
    </section>
  );
}
