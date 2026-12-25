import type { Metrics } from '@apps/dashboard/src/api.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import { duration, num, percent } from '@apps/dashboard/src/pages/metrics/format.js';
import { Fact } from '../Fact.js';

// ronin: its part of the work, how much it does without help and why it blocked.
export function Ronin({ m, words }: { m: Metrics; words: Words }) {
  const r = m.ronin;
  const reasonMax = Math.max(...r.blockReasons.map((x) => x.count), 1);

  return (
    <div className="mt-g3">
      <section className="pd-card mt-card">
        <h3>Parte del trabajo</h3>
        <div className="mt-big">
          {percent(r.share)} <small>de los issues resueltos</small>
        </div>
        <div className="mt-stack">
          <i style={{ width: `${(r.share ?? 0) * 100}%`, background: 'var(--hanko)' }} />
          <i style={{ width: `${r.share === null ? 0 : (1 - r.share) * 100}%`, background: 'var(--run)', opacity: '.6' }} />
        </div>
        <div className="mt-legend">
          <span>
            <i style={{ background: 'var(--hanko)' }} />
            El agente · {r.resolved}
          </span>
          <span>
            <i style={{ background: 'var(--run)', opacity: '.6' }} />
            Personas · {r.peopleResolved}
          </span>
        </div>
        <div className="mt-facts">
          <Fact label="Resolución, el agente" value={duration(r.resolutionMedian)} />
          <Fact label="Resolución, personas" value={duration(r.peopleResolutionMedian)} />
        </div>
      </section>
      <section className="pd-card mt-card">
        <h3>Sin ayuda</h3>
        <div className="mt-big">
          {percent(r.unblocked)} <small>terminó sin bloquearse</small>
        </div>
        <div className="mt-facts">
          <Fact label={capital(`${words.change.many} aprobados sin cambios`)} value={percent(r.firstTry)} />
          <Fact label="Intentos de fix" value={num(r.attempts)} small={`por ${words.change.one}`} />
        </div>
      </section>
      <section className="pd-card mt-card">
        <h3>
          Por qué se bloqueó{' '}
          <span className="m">
            {r.blocks} {r.blocks === 1 ? 'vez' : 'veces'}
          </span>
        </h3>
        {r.blockReasons.length ? (
          r.blockReasons.map((x) => (
            <div key={x.reason} className="mt-hbar">
              <span className="t" title={x.reason}>
                {x.reason}
              </span>
              <span className="b">
                <i style={{ width: `${(x.count / reasonMax) * 100}%`, background: 'var(--crit)' }} />
              </span>
              <span className="n">{x.count}</span>
            </div>
          ))
        ) : (
          <p className="m">No se bloqueó en este período.</p>
        )}
      </section>
    </div>
  );
}
