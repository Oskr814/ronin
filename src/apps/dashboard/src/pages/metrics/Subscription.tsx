import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { ago, useNow } from '@ui/time.js';
import { Account } from './components/Subscription/Account.js';
import { Head, NoWorkspace } from './Head.js';
import { useMetricsWorkspace } from './workspace.js';

// Métricas → Suscripción (#234): how much of the plan of each Claude account
// the workspace's repos run on gets used, whoever uses it; an account another
// workspace uses too says so. Computed by domains/metrics/subscription.ts;
// this only draws it.

const EVERY_MS = 5 * 60_000;

export function Subscription() {
  const shell = useShell();
  const now = useNow();
  const [account, setAccount] = useViewState('su.account', '');
  const workspace = useMetricsWorkspace();
  const slug = workspace?.slug ?? '';
  const query = useQuery({
    queryKey: ['subscription', slug],
    queryFn: () => ok(client.api.metrics.subscription.$get({ query: { workspace: slug } })),
    enabled: Boolean(workspace),
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);
  const data = query.data;
  const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? (query.error as Error).message : null;
  // An account chosen in another workspace isn't this one's: all of them, then.
  const one = data?.accounts.includes(account) ? account : '';
  const filters = (
    <div className="mt-filters">
      <select id="su-cuenta" aria-label="Cuenta" value={one} onChange={(e) => setAccount(e.target.value)}>
        <option value="">Todas las cuentas</option>
        {(data?.accounts ?? []).map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </select>
    </div>
  );
  const head = (
    <Head
      tab="suscripcion"
      lead={`Cuánto se aprovecha cada cuenta de Claude de ${workspace?.name ?? 'el workspace'}: cuánto de la cuota semanal se usa antes de que se reinicie y cuánto de la de 5 horas.`}
      filters={filters}
    />
  );
  if (!workspace) return <NoWorkspace head={head} />;
  if (!data)
    return (
      <div className="today mt">
        {head}
        {error ? <p className="bad">{error}</p> : <div className="empty">Calculando…</div>}
      </div>
    );

  const shown = data.cuentas.filter((c) => !one || c.account === one);
  const last = shown
    .map((c) => c.lastMeasuredAt)
    .filter((x): x is string => Boolean(x))
    .sort()
    .at(-1);
  return (
    <div className="today mt">
      {head}
      <div className="mt-asof">
        Medido en cada corrida de ronin{last ? ` · la última ${ago(last, now)}` : ' · todavía sin mediciones'}
        {query.isFetching ? ' · actualizando…' : ''}
        {error ? (
          <>
            {' '}
            · <span className="bad">{error}</span>
          </>
        ) : null}
      </div>
      {shown.length ? (
        shown.map((c) => <Account key={c.account} c={c} now={now} workspace={workspace.slug} />)
      ) : (
        <p className="m">Ningún repositorio del workspace usa una cuenta de Claude todavía.</p>
      )}
      <details className="su-how">
        <summary>Cómo se calcula</summary>
        <p>
          <b>El uso de la cuenta</b> es el que informa Anthropic en cada corrida de ronin: el % usado de la ventana semanal y de la de 5 horas. Cuenta todo lo
          que se hace con la cuenta, no solo ronin. Entre una corrida y otra no hay mediciones: lo que otros usen en ese rato aparece en la siguiente.
        </p>
        <p>
          <b>Una semana cerró</b> cuando su ventana se reinició; su cierre es la medición más alta. <b>Aprovechamiento</b> es el promedio de los cierres de las
          últimas 4. <b>Proyección</b> lleva el ritmo de las últimas 48 horas hasta el reinicio.
        </p>
        <p>
          <b>El plan</b> sale de la cuenta de Claude: lo dice su inicio de sesión. Team y Enterprise se pagan aparte y no tienen precio.
        </p>
      </details>
    </div>
  );
}
