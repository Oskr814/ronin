import type { Metrics } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { DAY_MS } from '@apps/dashboard/src/lib/format.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import { ago, useNow } from '@ui/time.js';
import { duration, num, percent } from '@apps/dashboard/src/pages/metrics/format.js';
import { Delta } from '../Delta.js';
import { Fact } from '../Fact.js';
import { MiniBars } from '../MiniBars.js';

const AGE_COLOR = ['var(--ok)', 'var(--run)', 'var(--warn)', 'var(--crit)'];

// Salud del flujo: how old the backlog is, what waits for a review and the deploys.
export function Health({ m, words }: { m: Metrics; words: Words }) {
  const shell = useShell();
  const now = useNow();
  const c = m.current;
  const h = m.health;
  const ages = h.ages.map((a, i) => ({ ...a, color: AGE_COLOR[i] }));
  const d = m.deploys;
  const itemButton = (repoName: string, number: number) => (
    <button
      className="link"
      onClick={(e) => {
        e.stopPropagation();
        shell.openItem(`${repoName}#${number}`);
      }}
    >
      #{number}
    </button>
  );

  return (
    <div className="mt-g3">
      <section className="pd-card mt-card">
        <h3>
          Antigüedad del backlog <span className="m">{h.open} abiertos</span>
        </h3>
        <div className="mt-stack">
          {ages.map((a) => (
            <i key={a.label} style={{ width: `${h.open ? (a.count / h.open) * 100 : 0}%`, background: a.color }} />
          ))}
        </div>
        {ages.map((a) => (
          <div key={a.label} className="mt-hbar mt-key">
            <span className="t">
              <i style={{ background: a.color }} />
              {a.label}
            </span>
            <span />
            <span className="n">{a.count}</span>
          </div>
        ))}
        <div className="mt-facts">
          <Fact label="Sin asignar" value={h.unassigned} />
          <Fact label="Asignados, quietos hace 30 días" value={h.stale} />
          <Fact label="Reabiertos" value={h.reopened} small={`de ${c.resolved}`} />
          <Fact label="Cerrados sin hacer" value={h.notPlanned} />
        </div>
      </section>
      <section className="pd-card mt-card">
        <h3>
          {capital(words.change.many)} esperando review <span className="m">hace más de 2 días</span>
        </h3>
        <ul className="mt-list">
          {h.waitingReview.length ? (
            h.waitingReview.map((w) => (
              <li key={`${w.repo}#${w.number}`}>
                {itemButton(w.repo, w.number)}
                <span className="t">{w.title}</span>
                <span className={`a${now - Date.parse(w.since) > 5 * DAY_MS ? ' mt-warn' : ''}`}>
                  {ago(w.since, now)} · {w.reviewers.map((x) => `@${x}`).join(', ')}
                </span>
              </li>
            ))
          ) : (
            <li className="m">Ninguno.</li>
          )}
        </ul>
        {h.waitingReviewTotal > h.waitingReview.length ? <div className="mt-sub">y {h.waitingReviewTotal - h.waitingReview.length} más</div> : null}
        <div className="mt-facts">
          <Fact label={`De ${words.change.one} abierto a merge`} value={duration(h.mergeMedian)} small="mediana" />
          <Fact label="Mergeados sin pedir cambios" value={percent(h.firstTry)} />
        </div>
      </section>
      <section className="pd-card mt-card">
        <h3>
          Despliegues <span className="m">{d ? (d.repos.length === 1 ? d.repos[0] : `${d.repos.length} repositorios`) : ''}</span>
        </h3>
        {d ? (
          <>
            <div className="mt-big">
              {d.count}{' '}
              <small>
                en {m.days} días · {num(d.perWeek)} por semana
              </small>
            </div>
            <div className="mt-sub">
              <Delta cur={d.count} prev={d.previous} upIsGood />
            </div>
            <div className="mt-facts">
              <Fact label="De merge a producción" value={duration(d.leadMedian)} small="mediana" />
            </div>
            <MiniBars values={d.perBucket} color="var(--repo-1)" />
          </>
        ) : (
          <p className="m">Ningún repositorio publica releases: sin releases no hay cómo saber cuándo algo llegó a producción.</p>
        )}
      </section>
    </div>
  );
}
