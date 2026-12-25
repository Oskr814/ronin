import type { ReactNode } from 'react';
import type { Metrics } from '@apps/dashboard/src/api.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { CaseLink } from '../Autonomy/CaseLink.js';
import { Fact } from '../Fact.js';

// What the agent's review missed (#1341): the problems people found on its
// changes afterwards, each one opening its change.

const WHERE = { code: 'Se veía en el código', screen: 'Solo en la pantalla' };

const Card = ({ children }: { children: ReactNode }) => (
  <section className="pd-card mt-card mt-seen">
    <h3>Lo que la review no vio</h3>
    {children}
  </section>
);

function nothing({ started, prs, others }: Metrics['misses'], words: Words): string {
  if (!started) return `Se cuenta desde el próximo ${words.change.one} que se mergee.`;
  if (!prs) return `No se mergeó ningún ${words.change.one} en este período.`;
  const asked = others ? ` Hubo ${others} ${others === 1 ? 'pedido' : 'pedidos'} de otro tipo.` : '';

  return `Nadie encontró un problema en este período.${asked}`;
}

export function Misses({ m, words }: { m: Metrics; words: Words }) {
  const x = m.misses;
  const total = x.code + x.screen;
  if (!total)
    return (
      <Card>
        <p className="m">{nothing(x, words)}</p>
      </Card>
    );

  return (
    <Card>
      <div className="mt-seen-g">
        <div>
          <div className="mt-big">
            {total} <small>{total === 1 ? 'problema' : 'problemas'} encontró una persona</small>
          </div>
          <div className="mt-stack">
            <i style={{ width: `${(x.code / total) * 100}%`, background: 'var(--warn)' }} />
            <i style={{ width: `${(x.screen / total) * 100}%`, background: 'var(--faint)' }} />
          </div>
          <div className="mt-legend">
            <span>
              <i style={{ background: 'var(--warn)' }} />
              {WHERE.code} · {x.code}
            </span>
            <span>
              <i style={{ background: 'var(--faint)' }} />
              {WHERE.screen} · {x.screen}
            </span>
          </div>
          <div className="mt-facts">
            <Fact label={`${capital(words.change.many)} con alguno`} value={x.withMisses} small={`de ${x.prs}`} />
            <Fact label="Otros pedidos" value={x.others} small="gustos o ideas nuevas" />
          </div>
        </div>
        <div>
          <div className="mt-ready-sub">{x.list.length < total ? `Los últimos ${x.list.length} problemas` : 'Los problemas'}</div>
          <ul className="mt-misses">
            {x.list.map((p, i) => (
              <li key={i}>
                <CaseLink repo={p.repo} pr={p.pr} />
                <span className="t">{p.title}</span>
                <span className={`mt-miss-why ${p.kind}`}>{WHERE[p.kind]}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Card>
  );
}
