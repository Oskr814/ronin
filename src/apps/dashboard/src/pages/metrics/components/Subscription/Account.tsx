import type { ReactNode } from 'react';
import type { SubscriptionAccount } from '@apps/dashboard/src/api.js';
import { useCommonWords, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { typeName } from '@apps/dashboard/src/lib/runs.js';
import { pct } from '@apps/dashboard/src/lib/format.js';
import { day, left, money, num, when } from '@apps/dashboard/src/pages/metrics/format.js';
import { ALL, OTHERS, RONIN } from './colors.js';
import { Table } from './Table.js';
import { WeekChart } from './WeekChart.js';
import { WeeksChart } from './WeeksChart.js';

// Team and Enterprise are paid apart (#1050): no price to compare with.
const PAID_APART = ['team', 'enterprise'];

export function Account({ c, now }: { c: SubscriptionAccount; now: number }) {
  const shell = useShell();
  const words = useCommonWords();
  const w = c.week;
  const apart = PAID_APART.includes(c.plan.id);
  const price = c.plan.priceUsd !== null ? `${money(c.plan.priceUsd)} al mes` : apart ? 'se paga aparte' : 'sin precio';
  const noRatio = apart ? 'El plan se paga aparte: no tiene precio para comparar.' : 'Sin el precio del plan: no se pudo leer de la cuenta.';
  const tile = (label: string, value: ReactNode, detail: ReactNode, extra: ReactNode = null) => (
    <div className="tile">
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      <div className="d">{detail}</div>
      {extra}
    </div>
  );
  const split =
    w && w.ronin !== null ? (
      <>
        <div className="su-split" aria-hidden="true">
          <i style={{ width: `${w.ronin * 100}%`, background: RONIN }} />
          <i style={{ width: `${w.others! * 100}%`, background: OTHERS }} />
        </div>
        <div className="su-key">
          <span>
            <i style={{ background: RONIN }} />
            ronin {pct(w.ronin)}
          </span>
          <span>
            <i style={{ background: OTHERS }} />
            otros {pct(w.others!)}
          </span>
        </div>
      </>
    ) : null;
  const exhausts = w?.projection.exhaustsAt && Date.parse(w.projection.exhaustsAt) < Date.parse(w.resetsAt);
  const v = c.value;
  const legend =
    w?.ronin === null || (!w && c.weeks.every((x) => x.ronin === null)) ? (
      <span>
        <i style={{ background: ALL }} />
        Toda la cuenta
      </span>
    ) : (
      <>
        <span>
          <i style={{ background: RONIN }} />
          ronin (estimado)
        </span>
        <span>
          <i style={{ background: OTHERS }} />
          Otros usos de la cuenta
        </span>
      </>
    );
  const s = c.spend;
  const total = s.byTask.reduce((sum, x) => sum + x.usd, 0);
  const max = Math.max(...s.byTask.map((x) => x.usd), 0.01);
  const rest = s.byTask.slice(7).reduce((sum, x) => sum + x.usd, 0);
  const bars: Array<[string, number]> = [
    ...s.byTask.slice(0, 7).map((x): [string, number] => [typeName(x.key), x.usd]),
    ...(rest ? [['Otras', rest] as [string, number]] : []),
  ];
  const r = c.perResult;
  const fact = (label: string, x: { avgUsd: number | null; count: number }, unit: string) => (
    <div className="mt-fact">
      <div className="l">{label}</div>
      <div className="v">{money(x.avgUsd)}</div>
      <div className="mt-sub">{x.count ? `${x.count} ${unit}` : 'ninguno con corridas de ronin'}</div>
    </div>
  );
  return (
    <section className="su-acc">
      <div className="su-h">
        <h2>{c.account}</h2>
        <span className="su-plan">
          Plan <b>{c.plan.name}</b> · {price}
          {c.repos.length ? ` · ${c.repos.join(', ')}` : ''}
        </span>
        <button className="link" onClick={() => shell.openSettings('workspaces', 'default/claude')}>
          Ver la cuenta
        </button>
      </div>
      <div className="tiles su-tiles">
        {w
          ? tile(
              'Esta semana',
              pct(w.used),
              <>
                se reinicia en <b>{left(Date.parse(w.resetsAt) - now)}</b>
                {w.ronin === null ? ' · sin estimado de ronin todavía' : ''}
              </>,
              split,
            )
          : tile('Esta semana', '—', 'Sin mediciones esta semana: ronin no corrió con esta cuenta.')}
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
        {tile(
          'Rinde',
          v.ratio === null ? '—' : `${num(v.ratio, v.ratio < 1 ? 2 : 1)}×`,
          v.ratio === null ? noRatio : `${money(v.equivUsd)} en API por ${money(v.priceUsd)} de plan, últimos ${v.days} días (solo ronin)`,
        )}
      </div>
      <div className="mt-g2 su-g">
        {w ? (
          <section className="pd-card mt-card">
            <h3>
              Esta semana <span className="m">uso acumulado de la cuota semanal</span>
            </h3>
            <div className="mt-legend">
              {legend}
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
            <Table
              head={['Medición', 'Usado', 'ronin', 'Otros']}
              rows={[...w.series]
                .reverse()
                .map((p) => [when(p.at), pct(p.used), p.ronin === null ? '—' : pct(p.ronin), p.ronin === null ? '—' : pct(p.used - p.ronin)])}
            />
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
                {legend}
                <span>
                  <i style={{ background: 'var(--raise)', boxShadow: 'inset 0 0 0 1px var(--rule)' }} />
                  Sin usar
                </span>
              </div>
              <div className="mt-chart">
                <WeeksChart c={c} />
              </div>
              <Table
                head={['Semana', 'Cierre', 'ronin', 'Otros', 'Sin usar']}
                rows={[...c.weeks]
                  .reverse()
                  .map((x) => [
                    day(Date.parse(x.resetsAt) - 1),
                    pct(x.close),
                    x.ronin === null ? '—' : pct(x.ronin),
                    x.others === null ? '—' : pct(x.others),
                    pct(x.unused),
                  ])}
              />
            </>
          ) : null}
          {c.weeks.length ? null : <p className="mt-sub">Todavía no cerró ninguna semana medida: el historial empezó a guardarse con #233.</p>}
        </section>
      </div>
      <div className="mt-g2 su-g">
        <section className="pd-card mt-card">
          <h3>
            En qué se va lo de ronin <span className="m">equivalente en API, últimos {s.days} días</span>
          </h3>
          {bars.length ? (
            bars.map(([name, usd]) => (
              <div key={name} className="mt-hbar">
                <span className="t">{name}</span>
                <span className="b">
                  <i style={{ width: `${(usd / max) * 100}%`, background: RONIN }} />
                </span>
                <span className="n">
                  {money(usd)} · {Math.round((usd / (total || 1)) * 100)}%
                </span>
              </div>
            ))
          ) : (
            <p className="m">ronin no corrió con esta cuenta en este tiempo.</p>
          )}
          {s.byRepo.length > 1 ? (
            <div className="mt-sub" style={{ marginTop: '12px' }}>
              Por repositorio:{' '}
              {s.byRepo.map((x, i) => (
                <span key={x.key}>
                  {i ? ' · ' : ''}
                  {x.key} <b>{money(x.usd)}</b>
                </span>
              ))}
            </div>
          ) : null}
          {s.byTask.length ? (
            <Table
              head={['Tarea', 'Equivalente en API', 'Corridas', 'Parte']}
              rows={s.byTask.map((x) => [typeName(x.key), money(x.usd), x.runs, `${Math.round((x.usd / (total || 1)) * 100)}%`])}
            />
          ) : null}
        </section>
        <section className="pd-card mt-card">
          <h3>
            Cuánto cuesta cada resultado <span className="m">equivalente en API, últimos {r.days} días</span>
          </h3>
          <div className="su-facts">
            {fact('Por issue resuelto', r.issue, r.issue.count === 1 ? 'issue' : 'issues')}
            {fact(`Por ${words.change.one} mergeado`, r.pr, r.pr.count === 1 ? words.change.one : words.change.many)}
            {fact('Por pedido del portal', r.portal, r.portal.count === 1 ? 'pedido' : 'pedidos')}
          </div>
          <p className="mt-sub">
            Suma las corridas del issue, de su {words.change.one} y de sus reviews, también las que fallaron. Solo cuenta lo que ronin trabajó.
          </p>
        </section>
      </div>
    </section>
  );
}
