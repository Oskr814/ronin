import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { ago, useNow } from '@ui/time.js';
import { Account } from './components/Subscription/Account.js';
import { Head } from './Head.js';

// Métricas → Suscripción (#234): how much of each Claude account's plan gets
// used, whoever uses it, and how much of that is ronin (an estimate).
// Computed by domains/metrics/subscription.ts; this only draws it. ronin is
// --repo-0, other uses --repo-1 (the pair passes the colorblind and contrast
// checks in both themes), what's left unused the raised gray.

const EVERY_MS = 5 * 60_000;

export function Subscription() {
  const shell = useShell();
  const now = useNow();
  const [account, setAccount] = useViewState('su.account', '');
  const query = useQuery({ queryKey: ['subscription'], queryFn: () => ok(client.api.metrics.subscription.$get({ query: {} })), refetchInterval: EVERY_MS });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);
  const data = query.data;
  const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? (query.error as Error).message : null;
  const filters = (
    <div className="mt-filters">
      <select id="su-cuenta" aria-label="Cuenta" value={account} onChange={(e) => setAccount(e.target.value)}>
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
      lead="Cuánto se aprovecha cada cuenta de Claude: cuánto de la cuota semanal se usa antes de que se reinicie, qué parte es de ronin y en qué se va."
      filters={filters}
    />
  );
  if (!data)
    return (
      <div className="today mt">
        {head}
        {error ? <p className="bad">{error}</p> : <div className="empty">Calculando…</div>}
      </div>
    );
  const shown = data.cuentas.filter((c) => !account || c.account === account);
  const last = shown
    .map((c) => c.lastMeasuredAt)
    .filter((x): x is string => Boolean(x))
    .sort()
    .at(-1);
  return (
    <div className="today mt">
      {head}
      <div className="mt-asof">
        Medido en cada corrida de ronin{last ? ` · la última ${ago(last, now)}` : ' · todavía sin mediciones'} · la parte de ronin es un estimado
        {query.isFetching ? ' · actualizando…' : ''}
        {error ? (
          <>
            {' '}
            · <span className="bad">{error}</span>
          </>
        ) : null}
      </div>
      {shown.length ? shown.map((c) => <Account key={c.account} c={c} now={now} />) : <p className="m">No hay cuentas de Claude todavía.</p>}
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
          <b>La parte de ronin es un estimado.</b> ronin sabe cuánto habría costado cada corrida suya en la API. Cuando solo ronin usa la cuenta, eso dice
          cuánta cuota mueve cada dólar; si otros la usan a la vez, la cuota sube de más. Se toma lo que mueve un dólar en los intervalos más bajos de las
          últimas 4 semanas, y lo que sube por encima se asigna a otros usos. Hacen falta varias mediciones para tenerlo.
        </p>
        <p>
          <b>Rinde</b> compara lo que habrían costado las corridas de ronin en la API con el precio del plan. No cuenta lo que usan otros con la misma cuenta.
          El plan sale de la cuenta de Claude: lo dice su inicio de sesión. Team y Enterprise se pagan aparte y no tienen precio para comparar.
        </p>
      </details>
    </div>
  );
}
