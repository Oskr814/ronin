import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Sparkline } from '@apps/dashboard/src/lib/format.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ago, useNow } from '@ui/time.js';
import { hours } from '@apps/dashboard/src/lib/csv.js';
import { Delta } from './components/Delta.js';
import { Download } from './components/Download.js';
import { Health } from './components/Work/Health.js';
import { Histogram } from './components/Work/Histogram.js';
import { Misses } from './components/Work/Misses.js';
import { Movement } from './components/Work/Movement.js';
import { People } from './components/Work/People.js';
import { Ronin } from './components/Work/Ronin.js';
import { duration } from './format.js';
import { Head, NoWorkspace } from './Head.js';
import { useMetricsWorkspace } from './workspace.js';

// Métricas → Trabajo (#222, #839): how work moves in the workspace the
// dashboard is in (pages/metrics/workspace.ts): what
// comes in and goes out, how long it takes, who carries it and where it gets stuck.
// Admins only. The numbers come computed (domains/metrics/compute.ts); this
// only draws them. "Resolved" is an issue closed as completed, and times are
// calendar days.

const EVERY_MS = 5 * 60_000;

export function Work() {
  const shell = useShell();
  const session = useSession();
  const now = useNow();
  const [days, setDays] = useViewState<7 | 30 | 90>('mt.days', 30);
  const workspace = useMetricsWorkspace();
  const slug = workspace?.slug ?? '';
  const query = useQuery({
    queryKey: ['metrics', slug, days],
    queryFn: () => ok(client.api.metrics.$get({ query: { workspace: slug, days: String(days) } })),
    enabled: Boolean(workspace),
    placeholderData: keepPreviousData,
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);

  const m = query.isPlaceholderData ? undefined : query.data;
  const words = useCommonWords(workspace?.repos ?? session.repos);
  const filters = (
    <div className="mt-filters">
      <div className="mt-seg" role="group" aria-label="Período">
        {([7, 30, 90] as const).map((d) => (
          <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
            {d} días
          </button>
        ))}
      </div>
    </div>
  );
  const head = (
    <Head
      tab="trabajo"
      lead={`Cómo se mueve el trabajo en ${workspace?.name ?? 'el workspace'}: cuánto entra y cuánto sale, cuánto tarda, quién lo lleva y dónde se traba.`}
      filters={filters}
    />
  );
  if (!workspace) return <NoWorkspace head={head} />;
  if (!m) {
    const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? (query.error as Error).message : null;
    return (
      <div className="today mt">
        {head}
        {error ? (
          <p className="bad">{error}</p>
        ) : (
          <div className="empty">
            {query.data ? 'Calculando…' : 'Leyendo el trabajo del workspace… La primera vez trae 6 meses de historia y puede tardar unos segundos.'}
          </div>
        )}
      </div>
    );
  }

  const c = m.current,
    p = m.previous,
    s = m.series;
  const oldest = m.sources
    .map((x) => x.syncedAt)
    .filter((x): x is string => Boolean(x))
    .sort()[0];
  const failed = m.sources.filter((x): x is typeof x & { error: string } => 'error' in x && Boolean(x.error));
  const tile = (label: string, value: ReactNode, unit: string, delta: ReactNode, series: Array<number | null>) => (
    <div className="tile">
      <div className="l">{label}</div>
      <div className="v">
        {value}
        {unit ? <small>{unit}</small> : null}
      </div>
      <div className="d">{delta}</div>
      {series.length > 1 ? <Sparkline values={series} /> : null}
    </div>
  );
  const per = m.days === 7 ? 'día' : 'semana';
  const resolvedN = m.resolution.tramos.reduce((sum, t) => sum + t.count, 0);

  return (
    <div className="today mt">
      {head}
      <div className="mt-asof">
        Últimos {m.days} días, comparados con los {m.days} anteriores{oldest ? ` · datos de ${ago(oldest, now)}` : ''}
        {query.isFetching ? ' · actualizando…' : ''}
      </div>
      {failed.map((x) => (
        <p key={x.workspace} className="bad">
          No se pudo leer {workspace.name}: {x.error}. Se muestran los datos anteriores.
        </p>
      ))}
      <div className="tiles mt-tiles">
        {tile(
          'Issues resueltos',
          c.resolved,
          '',
          <Delta cur={c.resolved} prev={p.resolved} upIsGood />,
          s.map((x) => x.resolved),
        )}
        {tile(
          'Tiempo de resolución',
          duration(c.resolutionMedian),
          'mediana',
          <Delta cur={c.resolutionMedian} prev={p.resolutionMedian} upIsGood={false} fmt={duration} />,
          s.map((x) => x.resolutionMedian),
        )}
        {tile(
          'Issues nuevos',
          c.opened,
          '',
          <Delta cur={c.opened} prev={p.opened} upIsGood />,
          s.map((x) => x.opened),
        )}
        {tile(
          capital(`${words.change.many} mergeados`),
          c.merged,
          '',
          <Delta cur={c.merged} prev={p.merged} upIsGood />,
          s.map((x) => x.merged),
        )}
        {tile(
          'Hasta la primera review',
          duration(c.firstReviewMedian),
          'mediana',
          <Delta cur={c.firstReviewMedian} prev={p.firstReviewMedian} upIsGood={false} fmt={duration} />,
          s.map((x) => x.firstReviewMedian),
        )}
        {tile(
          'Backlog abierto',
          c.backlog,
          '',
          <Delta cur={c.backlog} prev={p.backlog} upIsGood={false} />,
          s.map((x) => x.backlog),
        )}
      </div>
      <h2 className="mt-sect">Movimiento</h2>
      <div className="mt-g2">
        <section className="pd-card mt-card">
          <h3>
            Entra y sale <span className="m">por {per}</span>
          </h3>
          <div className="mt-legend">
            <span>
              <i style={{ background: 'var(--faint)' }} />
              Issues nuevos
            </span>
            <span>
              <i style={{ background: 'var(--ok)' }} />
              Resueltos
            </span>
            <span>
              <i className="ln" />
              Backlog abierto
            </span>
          </div>
          <div className="mt-chart">
            <Movement m={m} />
          </div>
        </section>
        <section className="pd-card mt-card">
          <h3>
            Cuánto tarda en resolverse{' '}
            <span className="m">
              {resolvedN} {resolvedN === 1 ? 'issue' : 'issues'}
            </span>
          </h3>
          <div className="mt-sub">
            Desde que se abre hasta que se cierra como completado. Mediana <b>{duration(c.resolutionMedian)}</b>
            {c.resolutionP90 !== null ? (
              <>
                {' '}
                · 9 de cada 10 en menos de <b>{duration(c.resolutionP90)}</b>
              </>
            ) : null}
            .
          </div>
          <div className="mt-chart">
            <Histogram ranges={m.resolution.tramos} />
          </div>
        </section>
      </div>
      <h2 className="mt-sect">Por persona</h2>
      <section className="pd-card mt-card">
        <People m={m} words={words} />
        <p className="mt-sub">
          Cada persona asignada a un issue se lleva el crédito. «Rondas de review»: cuántas veces, en promedio, le pidieron cambios a {words.change.a} suyo
          antes de mergearlo. «Tarda en revisar»: desde que le piden la review hasta que deja la primera. Toca una fila para ver su semana a semana y lo que
          tiene abierto.
        </p>
        <Download
          name={`ronin-trabajo-${slug}-${m.days}-dias`}
          head={[
            'Persona',
            'Asignados abiertos',
            'Resueltos',
            'Mediana resolución (h)',
            capital(`${words.change.many} mergeados`),
            'Rondas de review',
            'Reviews hechas',
            'Tarda en revisar (h)',
            'Esperan su review',
          ]}
          rows={m.people.map((x) => [
            x.login,
            x.open,
            x.resolved,
            hours(x.resolutionMedian),
            x.merged,
            x.reviewRounds,
            x.reviews,
            hours(x.reviewWaitMedian),
            x.waitingOnThem,
          ])}
        />
      </section>
      <h2 className="mt-sect">Salud del flujo</h2>
      <Health m={m} words={words} />
      <h2 className="mt-sect">El agente</h2>
      <Ronin m={m} words={words} />
      <Misses m={m} words={words} />
    </div>
  );
}
