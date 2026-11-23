import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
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
const READY_CASES = 15;
const SCOPES = ['A1', 'A2', 'A3', 'A4'] as const;
const LEVELS = ['review', 'shadow', 'tacit', 'free'] as const;
type Level = (typeof LEVELS)[number];
const LEVEL_NAME: Record<Level, string> = { review: 'Con revisión', shadow: 'En sombra', tacit: 'Aprobación tácita', free: 'Libre' };
// The ceilings of #739: what's structural gets to tacit at most, and the team's never leaves review.
const CEILING: Record<(typeof SCOPES)[number], Level> = { A1: 'free', A2: 'free', A3: 'tacit', A4: 'review' };

const PROPOSAL_KIND: Record<string, string> = { guideline: 'Lineamiento', instruction: 'Indicación para una skill', ronin: 'Cambio a ronin' };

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

  const queryClient = useQueryClient();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setLevel = async (r: { repo: string; app: string; scope: string }, level: Level) => {
    const key = `${r.repo} ${r.app} ${r.scope}`;
    setSaving(key);
    setError(null);
    try {
      await ok(client.api.metrics.autonomy.level.$post({ json: { ...r, level } }));
      await queryClient.invalidateQueries({ queryKey: ['metrics-autonomy'] });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo cambiar el nivel: ${(e as Error).message}`);
    } finally {
      setSaving(null);
    }
  };
  const [deciding, setDeciding] = useState<string | null>(null);
  const decide = async (id: string, action: 'apply' | 'dismiss') => {
    setDeciding(id);
    setError(null);
    try {
      const { proposal } = await ok(client.api.metrics.autonomy.proposals[':id'].$post({ param: { id }, json: { action } }));
      shell.toast(
        action === 'dismiss'
          ? 'Descartada.'
          : proposal.kind === 'guideline'
            ? 'Listo: el issue quedó abierto en el repositorio del producto.'
            : proposal.kind === 'instruction'
              ? `Listo: ${proposal.result ?? 'quedó en la skill'}.`
              : 'Marcada como aplicada: el cambio a ronin se hace a mano.',
      );
      await queryClient.invalidateQueries({ queryKey: ['metrics-autonomy'] });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo: ${(e as Error).message}`);
    } finally {
      setDeciding(null);
    }
  };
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

      <h2 className="mt-sect">Cuánta revisión necesita cada alcance</h2>
      {m.byRepo.map((r) => (
        <section key={r.repo} className="pd-card mt-card">
          <h3>{r.repo}</h3>
          <Table
            head={[['Aplicación'], ['Alcance'], ['Nivel'], ['Casos', 'num'], ['Limpios', 'num'], ['En sombra', 'num'], ['']]}
            rows={r.readiness
              .filter((x) => x.cases > 0 || x.level !== 'review' || x.shadowCases > 0)
              .map((x) => [
                x.app,
                SCOPE_NAME[x.scope],
                <select
                  key="level"
                  aria-label={`Nivel de ${x.app}, ${SCOPE_NAME[x.scope]}`}
                  value={x.level}
                  disabled={saving !== null || x.scope === 'A4'}
                  onChange={(e) => void setLevel({ repo: r.repo, app: x.app, scope: x.scope }, e.target.value as Level)}
                >
                  {LEVELS.slice(0, LEVELS.indexOf(CEILING[x.scope]) + 1).map((l) => (
                    <option key={l} value={l}>
                      {LEVEL_NAME[l]}
                    </option>
                  ))}
                </select>,
                x.cases || '—',
                x.cases ? `${x.clean} de ${x.cases}` : '—',
                x.shadowCases ? `${x.shadowAgreed} de ${x.shadowCases} coinciden` : '—',
                x.ready ? (
                  <span className="okc">Listo para subir</span>
                ) : (
                  <span className="m">{x.cases < READY_CASES ? `Faltan ${READY_CASES - x.cases} casos` : ''}</span>
                ),
              ])}
            empty="Todavía no hay casos: cada cambio de ronin que se mergea suma uno a su alcance."
          />
        </section>
      ))}
      {error && <p className="bad">{error}</p>}
      <div className="mt-sub">
        Un alcance está listo para subir con {READY_CASES} casos propios, 9 de cada 10 limpios (el diff no pasó del alcance estimado ni tocó lo que la propuesta
        no nombraba) y, desde la sombra, 9 de cada 10 decisiones que coinciden con lo que ronin habría hecho. ronin solo lo avisa: el nivel lo sube una persona.
        Lo baja ronin, un paso, cuando alguien frena un cambio. Con «aprobación tácita» o «libre», ronin aprueba el {w.change.one} dentro de ronin cuando pasa
        los controles; si la protección de la rama pide una aprobación en GitHub, el repositorio tiene que mergear como administrador.
      </div>

      <h2 className="mt-sect">Propuestas de mejora</h2>
      <section className="pd-card mt-card">
        {m.proposals.length ? (
          <ul className="mt-props">
            {m.proposals.map((p) => (
              <li key={p.id} data-proposal={p.id}>
                <div>
                  <b>{PROPOSAL_KIND[p.kind]}</b> · <code>{p.target}</code> <span className="m">· {p.repo}</span>
                </div>
                <pre>{p.change}</pre>
                <p>{p.why}</p>
                {p.cases.length ? <p className="m">Los casos: {p.cases.join(', ')}</p> : null}
                <div className="acts">
                  <button className="btn-s primary" disabled={deciding !== null} onClick={() => void decide(p.id, 'apply')}>
                    {p.kind === 'guideline' ? 'Abrir un issue' : p.kind === 'instruction' ? 'Sumar a la skill' : 'Marcar como aplicada'}
                  </button>
                  <button className="btn-s" disabled={deciding !== null} onClick={() => void decide(p.id, 'dismiss')}>
                    Descartar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="m">
            Sin propuestas abiertas. Cada lunes, ronin revisa la semana de cada repositorio y, si encuentra un patrón en lo que se decidió, propone un
            lineamiento, una indicación para una skill o un cambio a ronin.
          </div>
        )}
      </section>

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
