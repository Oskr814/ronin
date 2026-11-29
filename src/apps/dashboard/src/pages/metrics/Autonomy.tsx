import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, client, ok, type AutonomyMetrics as Data } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ago, useNow } from '@ui/time.js';
import { LEVEL_NAME, SCOPE_NAME, SCOPES } from '@apps/dashboard/src/lib/autonomy.js';
import { Head } from './Head.js';
import { Table } from './components/Table.js';

// Métricas → Autonomía (#739): whether ronin can work with less review, per
// app and scope, in three questions a dev answers before raising a level —
// does it have enough cases, did they come out as proposed, and (in shadow)
// did the dev decide what ronin would have — with the cases that fail
// them, each one opening its request or its change. Only numbers: the level
// is set in Ajustes → Workspaces → Autonomía.

const EVERY_MS = 5 * 60_000;
const READY_CASES = 15;
const READY_SHARE = 0.9;
const PROPOSAL_KIND: Record<string, string> = { guideline: 'Lineamiento', instruction: 'Indicación para una skill', ronin: 'Cambio a ronin' };

type Readiness = Data['byRepo'][number]['readiness'][number];
type Miss = Readiness['misses'][number];

const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);

// A request (P-n) or a change (repo#n), opening its page in the dashboard.
function CaseLink({ repo, request, pr }: { repo: string; request?: number; pr?: number }) {
  const shell = useShell();
  if (request)
    return (
      <a
        className="link"
        href={`/pedidos/${request}`}
        onClick={(event) => {
          event.preventDefault();
          shell.openRequest(request);
        }}
      >
        P-{request}
      </a>
    );
  if (pr)
    return (
      <a
        className="link"
        href={`/${repo}/pull/${pr}`}
        onClick={(event) => {
          event.preventDefault();
          shell.openItem(`${repo}#${pr}`);
        }}
      >
        #{pr}
      </a>
    );

  return null;
}

// One of the conditions to be ready: how far it is, against what it needs.
function Check({ label, desc, met, value, bar, goal }: { label: string; desc: string; met: boolean; value: ReactNode; bar: number; goal: number }) {
  return (
    <div className={`mt-check${met ? ' met' : ''}`}>
      <div className="mt-check-h">
        <span className="mt-check-i" aria-hidden="true">
          {met ? '✓' : '○'}
        </span>
        <b>{label}</b>
        <span className="mt-check-v">{value}</span>
      </div>
      <div className="mt-check-b" role="presentation">
        <i style={{ width: `${Math.min(100, bar)}%` }} />
        <s style={{ left: `${goal}%` }} />
      </div>
      <div className="mt-check-d">{desc}</div>
    </div>
  );
}

function ReadyCard({ repo, x, titles, workspace }: { repo: string; x: Readiness; titles: Record<string, string>; workspace: string | null }) {
  const shell = useShell();
  const enough = x.cases >= READY_CASES;
  const cleanOk = x.cases > 0 && x.clean >= READY_SHARE * x.cases;
  const shadow = x.level === 'shadow';
  const shadowOk = x.shadowCases >= READY_CASES && x.shadowAgreed >= READY_SHARE * x.shadowCases;
  const titleOf = (m: Miss) => (m.request ? titles[String(m.request)] : undefined);

  return (
    <section className="pd-card mt-card mt-ready" data-ready={`${x.app} ${x.scope}`}>
      <h3>
        {x.app} · {SCOPE_NAME[x.scope]} <span className="m">{x.scope}</span>
        <span className="int-chip">{LEVEL_NAME[x.level] ?? x.level}</span>
        {x.ready ? <span className="int-chip ok">Listo para subir</span> : null}
      </h3>
      <Check
        label="Casos"
        desc={`Cambios de este alcance ya mergeados. Hacen falta ${READY_CASES} para juzgar.`}
        met={enough}
        value={`${x.cases} de ${READY_CASES}`}
        bar={pct(x.cases, READY_CASES)}
        goal={100}
      />
      <Check
        label="Salieron como se propuso"
        desc="El diff no salió más grande que lo estimado ni tocó archivos que la propuesta técnica no nombraba. Hace falta 90 %."
        met={cleanOk}
        value={x.cases ? `${x.clean} de ${x.cases} · ${pct(x.clean, x.cases)} %` : '—'}
        bar={pct(x.clean, x.cases)}
        goal={90}
      />
      {shadow ? (
        <Check
          label="El dev decidió lo que ronin habría hecho"
          desc={`En sombra, ronin anota si lo habría hecho solo y lo compara con lo que decidió el dev. Hacen falta ${READY_CASES} decisiones y 90 %.${
            x.shadowPending ? ` ${x.shadowPending === 1 ? 'Uno espera' : `${x.shadowPending} esperan`} la decisión de un dev.` : ''
          }`}
          met={shadowOk}
          value={x.shadowCases ? `${x.shadowAgreed} de ${x.shadowCases} · ${pct(x.shadowAgreed, x.shadowCases)} %` : 'Sin decisiones'}
          bar={pct(x.shadowAgreed, x.shadowCases)}
          goal={90}
        />
      ) : null}
      {x.misses.length ? (
        <>
          <div className="mt-ready-sub">Los casos que no cuentan a favor</div>
          <ul className="mt-misses">
            {x.misses.map((m, i) => (
              <li key={i}>
                <CaseLink repo={repo} request={m.request} pr={m.request ? undefined : m.pr} />
                <span className="t">
                  {titleOf(m) ?? (m.pr ? `${repo.split('/')[1]}#${m.pr}` : '')}
                  {m.request && m.pr ? (
                    <>
                      {' '}
                      <CaseLink repo={repo} pr={m.pr} />
                    </>
                  ) : null}
                </span>
                <span className="mt-miss-why">{m.why}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {workspace ? (
        <div className="mt-ready-go">
          <a
            href={`/ajustes/workspaces/${workspace}/autonomia`}
            onClick={(event) => {
              event.preventDefault();
              shell.openSettings('workspaces', `${workspace}/autonomia`);
            }}
          >
            Cambiar el nivel en Ajustes ›
          </a>
        </div>
      ) : null}
    </section>
  );
}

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
      lead="Si ronin puede trabajar con menos revisión en cada alcance de cada aplicación: cuántos casos tiene, si salieron como se propuso y si el equipo decidió lo que ronin habría hecho. El nivel se cambia en los ajustes de cada workspace."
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
        Cada alcance se juzga con sus propios casos, de todo el historial y no solo del período. ronin marca «Listo para subir» cuando se cumple todo; el nivel
        lo sube una persona.
      </p>
      {shown.every((r) => !r.readiness.length) ? (
        <div className="empty">Todavía no hay casos: cada {w.change.one} de ronin que se mergea suma uno a su alcance.</div>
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
          <h2 className="mt-sect">¿ronin estima bien el tamaño?</h2>
          <p className="mt-sub mt-sect-lead">
            Antes de escribir el código, ronin estima el alcance de cada pedido del portal. Aquí se compara con lo que salió en el diff, en el período. Lo que
            importa es lo que salió más grande: ahí se habría revisado menos de lo necesario.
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
                  Cada fila es lo que ronin estimó; cada columna, lo que salió. Lo que queda a la derecha de la diagonal salió más grande.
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
            Sin propuestas abiertas. Cada lunes, ronin revisa la semana de cada repositorio y, si encuentra un patrón en lo que se decidió, propone un
            lineamiento, una indicación para una skill o un cambio a ronin.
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
          empty={`Todavía no hay ${w.change.many} de ronin mergeados en este período.`}
        />
        <div className="mt-sub">El alcance lo dan reglas sobre los archivos del diff y las zonas de ARCHITECTURE.md del producto.</div>
      </section>
    </div>
  );
}
