import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, client, ok, type AutonomyMetrics as Data } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ago, useNow } from '@ui/time.js';
import { SCOPE_NAME, SCOPES } from '@apps/dashboard/src/lib/autonomy.js';
import { Head, NoWorkspace } from './Head.js';
import { Table } from './components/Table.js';
import { CaseLink } from './components/Autonomy/CaseLink.js';
import { ReadyCard } from './components/Autonomy/ReadyCard.js';
import { repoIn, useMetricsWorkspace } from './workspace.js';

// Métricas → Autonomía (#739), of the workspace the dashboard is in
// (pages/metrics/workspace.ts): whether ronin can work with less review, per
// app and scope, in three questions a dev answers before raising a level —
// does it have enough cases, did they come out as proposed, and (in shadow)
// did the dev decide what ronin would have — with the cases that fail
// them, each one opening its request or its change. Only numbers: the level
// is set in Ajustes → Workspaces → Autonomía.

const EVERY_MS = 5 * 60_000;
const PROPOSAL_KIND: Record<string, string> = { guideline: 'Lineamiento', instruction: 'Indicación para una skill', ronin: 'Cambio a la herramienta' };

export function Autonomy() {
  const shell = useShell();
  const session = useSession();
  const now = useNow();
  const [days, setDays] = useViewState<7 | 30 | 90>('mt.days', 30);
  const [chosen, setRepo] = useViewState('mt.repo', '');
  const workspace = useMetricsWorkspace();
  const slug = workspace?.slug ?? '';
  const repo = repoIn(chosen, workspace);
  const query = useQuery({
    queryKey: ['metrics-autonomy', slug, days, repo],
    queryFn: () => ok(client.api.metrics.autonomy.$get({ query: { workspace: slug, days: String(days), ...(repo ? { repo } : {}) } })),
    enabled: Boolean(workspace),
    placeholderData: keepPreviousData,
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);

  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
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
              : 'Marcada como aplicada: el cambio a la herramienta se hace a mano.',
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
  const repos = query.data?.repos ?? workspace?.repos ?? session.repos;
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
      lead={`Si se puede trabajar con menos revisión en cada alcance de cada aplicación de ${workspace?.name ?? 'el workspace'}: cuántos casos tiene, si salieron como se propuso y si el equipo decidió lo que el agente habría hecho. El nivel se cambia en los ajustes del workspace.`}
      filters={filters}
    />
  );
  if (!workspace) return <NoWorkspace head={head} />;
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
        <div className="empty">Sin base de datos, no se guarda el resultado de cada cambio.</div>
      </div>
    );
  }

  const titles = m.titles;
  const shown = m.byRepo.map((r) => ({
    ...r,
    readiness: r.readiness.filter((x) => x.cases > 0 || x.level !== 'review' || x.shadowCases + x.shadowPending > 0),
  }));
  const estimated = m.apps.filter((a) => a.estimated > 0);

  return (
    <div className="today mt">
      {head}

      <h2 className="mt-sect">¿Listo para menos revisión?</h2>
      <p className="mt-sub mt-sect-lead">
        Cada alcance se juzga con sus propios casos, de todo el historial y no solo del período. Dice «Listo para subir» cuando se cumple todo; el nivel lo sube
        una persona.
      </p>
      {shown.every((r) => !r.readiness.length) ? (
        <div className="empty">Todavía no hay casos: cada {w.change.one} del agente que se mergea suma uno a su alcance.</div>
      ) : (
        shown
          .filter((r) => r.readiness.length)
          .map((r) => (
            <div key={r.repo}>
              {shown.length > 1 ? <h3 className="mt-repo">{r.repo}</h3> : null}
              <div className="mt-g2">
                {r.readiness.map((x) => (
                  <ReadyCard key={`${x.app} ${x.scope}`} repo={r.repo} x={x} titles={titles} workspace={r.workspace} />
                ))}
              </div>
            </div>
          ))
      )}

      {estimated.length ? (
        <>
          <h2 className="mt-sect">¿Se estima bien el tamaño?</h2>
          <p className="mt-sub mt-sect-lead">
            Antes de escribir el código, el agente estima el alcance de cada pedido del portal. Aquí se compara con lo que salió en el diff, en el período. Lo
            que importa es lo que salió más grande: ahí se habría revisado menos de lo necesario.
          </p>
          <div className="mt-g2">
            {estimated.map((a) => (
              <section key={a.app} className="pd-card mt-card">
                <h3>{a.app}</h3>
                <div className="mt-facts">
                  <div className="mt-fact">
                    <div className="l">Con estimación</div>
                    <div className="v">{a.estimated}</div>
                  </div>
                  <div className="mt-fact">
                    <div className="l">Salieron más grandes</div>
                    <div className={`v${a.under ? ' mt-warn' : ''}`}>{a.under}</div>
                  </div>
                  <div className="mt-fact">
                    <div className="l">Se salieron de la propuesta</div>
                    <div className={`v${a.deviations ? ' mt-warn' : ''}`}>{a.deviations}</div>
                  </div>
                </div>
                <Table
                  head={[['Estimado → salió'], ...SCOPES.map((s): [string, string] => [SCOPE_NAME[s], 'num'])]}
                  rows={SCOPES.filter((e) => SCOPES.some((r) => a.matrix[e][r] > 0)).map((e) => [SCOPE_NAME[e], ...SCOPES.map((r) => a.matrix[e][r] || '—')])}
                  empty="Sin estimaciones."
                />
                <div className="mt-sub">
                  Cada fila es lo que se estimó; cada columna, lo que salió. Lo que queda a la derecha de la diagonal salió más grande.
                </div>
              </section>
            ))}
          </div>
        </>
      ) : null}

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
                {p.cases.length ? (
                  <>
                    <div className="mt-ready-sub">Los casos</div>
                    <ul className="mt-list">
                      {p.cases.map((c) => {
                        const n = /^P-(\d+)$/.exec(c)?.[1];
                        return (
                          <li key={c}>
                            {n ? <CaseLink repo={p.repo} request={Number(n)} /> : <span className="link">{c}</span>}
                            <span className="t">{n ? (titles[n] ?? '') : ''}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : null}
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
            Sin propuestas abiertas. Cada lunes se revisa la semana de cada repositorio y, si aparece un patrón en lo que se decidió, se propone un lineamiento,
            una indicación para una skill o un cambio a la herramienta.
          </div>
        )}
      </section>
      {error && <p className="bad">{error}</p>}

      <h2 className="mt-sect">Lo que se mergeó</h2>
      <section className="pd-card mt-card">
        <Table
          head={[[capital(w.change.one)], ['Qué era'], ['Aplicación'], ['Alcance'], ['Por qué'], ['Mergeado']]}
          rows={m.recent.map((o) => [
            <span key="ids" className="mt-ids">
              <CaseLink repo={o.repo} pr={o.pr} />
              {o.requestNumber ? <CaseLink repo={o.repo} request={o.requestNumber} /> : null}
            </span>,
            (o.requestNumber && titles[String(o.requestNumber)]) || (o.issueNumber ? `issue #${o.issueNumber}` : '—'),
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
          empty={`Todavía no hay ${w.change.many} del agente mergeados en este período.`}
        />
        <div className="mt-sub">El alcance lo dan reglas sobre los archivos del diff y las zonas de ARCHITECTURE.md del producto.</div>
      </section>
    </div>
  );
}
