import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ApiError, client, ok, type AutonomyMetrics as Data } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ago, useNow } from '@ui/time.js';
import { Head } from './Head.js';
import { Table } from './Requests.js';

// Métricas → Autonomía (#739): what came of ronin's merged changes, per app
// and scope, as the diff shows it, and how the estimate before the code
// compared with it. What a dev reads to decide whether a scope is ready to
// need less review.

const EVERY_MS = 5 * 60_000;
const SCOPES = ['A1', 'A2', 'A3', 'A4'] as const;
export const SCOPE_NAME: Record<(typeof SCOPES)[number], string> = { A1: 'Menor', A2: 'Acotado', A3: 'Estructural', A4: 'Del equipo' };

export function Autonomy() {
  const shell = useShell();
  const session = useSession();
  const now = useNow();
  const [days, setDays] = useViewState<7 | 30 | 90>('mt.days', 30);
  const [repo, setRepo] = useViewState('mt.repo', '');
  const query = useQuery({
    queryKey: ['metrics-autonomy', days, repo],
    queryFn: () => ok(client.api.metrics.autonomy.$get({ query: { days: String(days), ...(repo ? { repo } : {}) } })),
    placeholderData: keepPreviousData,
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);

  const m: Data | undefined = query.isPlaceholderData ? undefined : query.data;
  const repos = query.data?.repos ?? session.repos;
  const w = useCommonWords(repo ? [repo] : repos);
  const filters = (
    <div className="mt-filters">
      <div className="mt-seg" role="group" aria-label="Período">
        {([7, 30, 90] as const).map((d) => (
          <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
            {d} días
          </button>
        ))}
      </div>
      <select aria-label="Repositorio" value={repo} onChange={(e) => setRepo(e.target.value)}>
        <option value="">Todos los repositorios</option>
        {repos.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
    </div>
  );
  const head = (
    <Head
      tab="autonomia"
      lead={`Qué salió de los cambios de ronin que se mergearon: su alcance según el diff, por aplicación, cuánto acertó la estimación de antes del código y cuántas veces el ${w.change.one} tocó lo que la propuesta técnica no nombraba.`}
      filters={filters}
    />
  );
  if (!m) {
    const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? (query.error as Error).message : null;
    return (
      <div className="today mt">
        {head}
        {error ? <p className="bad">{error}</p> : <div className="empty">Calculando…</div>}
      </div>
    );
  }
  if (!m.database) {
    return (
      <div className="today mt">
        {head}
        <div className="empty">Sin base de datos, ronin no guarda el resultado de cada cambio.</div>
      </div>
    );
  }

  return (
    <div className="today mt">
      {head}
      <h2 className="mt-sect">Por aplicación</h2>
      <section className="pd-card mt-card">
        <Table
          head={[
            ['Aplicación'],
            ...SCOPES.map((s): [string, string] => [SCOPE_NAME[s], 'num']),
            ['Estimados', 'num'],
            ['Subestimados', 'num'],
            ['Fuera de la propuesta', 'num'],
          ]}
          rows={m.apps.map((a) => [
            a.app,
            ...SCOPES.map((s) => a.byScope[s] || '—'),
            a.estimated || '—',
            a.estimated ? `${a.under} de ${a.estimated}` : '—',
            a.estimated ? `${a.deviations} de ${a.estimated}` : '—',
          ])}
          empty={`Todavía no hay ${w.change.many} de ronin mergeados en este período.`}
        />
        <div className="mt-sub">
          El alcance lo dan reglas sobre los archivos del diff y las zonas de <code>ARCHITECTURE.md</code>. «Subestimados»: la estimación de antes del código
          fue menor que el diff. «Fuera de la propuesta»: el diff tocó archivos o zonas que la propuesta técnica no nombraba.
        </div>
      </section>

      {m.apps.some((a) => a.estimated > 0) && (
        <>
          <h2 className="mt-sect">Estimado contra real</h2>
          <div className="mt-g2">
            {m.apps
              .filter((a) => a.estimated > 0)
              .map((a) => (
                <section key={a.app} className="pd-card mt-card">
                  <h3>{a.app}</h3>
                  <Table
                    head={[['Estimado \\ real'], ...SCOPES.map((s): [string, string] => [SCOPE_NAME[s], 'num'])]}
                    rows={SCOPES.filter((e) => SCOPES.some((r) => a.matrix[e][r] > 0)).map((e) => [SCOPE_NAME[e], ...SCOPES.map((r) => a.matrix[e][r] || '—')])}
                    empty="Sin estimaciones."
                  />
                </section>
              ))}
          </div>
        </>
      )}

      <h2 className="mt-sect">Los últimos</h2>
      <section className="pd-card mt-card">
        <Table
          head={[[capital(w.change.one)], ['Aplicación'], ['Alcance'], ['Por qué'], ['Mergeado']]}
          rows={m.recent.map((o) => [
            `${o.repo.split('/')[1]}#${o.pr}${o.requestNumber ? ` · P-${o.requestNumber}` : ''}`,
            o.app ?? '—',
            <>
              {SCOPE_NAME[o.actual]}
              {o.estimated && o.estimated !== o.actual ? <span className="m"> (estimado {SCOPE_NAME[o.estimated].toLowerCase()})</span> : null}
            </>,
            [...o.reasons, ...(o.deviation ? [`fuera de la propuesta: ${[...o.deviation.zones, ...o.deviation.files].slice(0, 3).join(', ')}`] : [])].join(
              ' · ',
            ) || '—',
            ago(o.mergedAt, now),
          ])}
          empty={`Todavía no hay ${w.change.many} de ronin mergeados en este período.`}
        />
      </section>
    </div>
  );
}
