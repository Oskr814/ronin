import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { pct, when } from '@apps/dashboard/src/lib/format.js';
import { ago } from '@ui/time.js';
import { onCommit, Row, Sec, SectionLink, useChange } from './parts.js';
import type { Account, Accounts as AccountsData, ApiFallback, UsageWindow } from './model.js';
import type { Data } from './Settings.js';

// Cuentas de Claude (#234): the plan each account pays, for Métricas →
// Suscripción; the token its runs go on, pasted here and never shown again
// (only whether there is one). And each repo's API fallback (#421): what it
// spent of its cap, and the reset for when the credits are topped up.

const usd = (n: number | null) => (n === null ? '—' : `$${n}`);

export function Accounts({ data }: { data: Data }) {
  const d = data.accounts;
  if (!d)
    return (
      <>
        <h1>Cuentas de Claude</h1>
        <div className="empty">Cargando…</div>
      </>
    );
  const def = d.plans.find((p) => p.id === 'max5')!;
  return (
    <>
      <h1>Cuentas de Claude</h1>
      <p className="lead">
        Las cuentas con las que corre ronin, una por <code>claudeConfigDir</code> de <code>repos.json</code>. Cada una necesita su token para que corran sus
        agentes. El plan sirve para calcular en Métricas cuánto rinde cada una. Una cuenta sin elegir cuenta como {def.name} ({usd(def.priceUsd)}).
      </p>
      {d.cuentas.length ? (
        d.cuentas.map((c) => <Card key={c.account} c={c} d={d} />)
      ) : (
        <div className="aj-card">
          <div className="aj-row">
            <span className="m">Ningún repo tiene cuenta todavía.</span>
          </div>
        </div>
      )}
    </>
  );
}

function Card({ c, d }: { c: Account; d: AccountsData }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const a = c.account;
  const p = c.plan;
  const def = d.plans.find((x) => x.id === 'max5')!;
  const list = d.plans.find((x) => x.id === p.plan)?.priceUsd ?? null;
  const save = (body: { plan?: string | null; priceUsd?: number | null }) =>
    change(async () => {
      if (Number.isNaN(body.priceUsd)) throw new Error('El precio tiene que ser un número.');
      const { cuenta } = (await ok(client.api.settings.accounts[':account'].$post({ param: { account: a }, json: body }))) as { cuenta: Account };
      queryClient.setQueryData<AccountsData>(['settings', 'accounts'], (x) => x && { ...x, cuentas: x.cuentas.map((y) => (y.account === a ? cuenta : y)) });
      shell.toast(`Guardado: ${a} en ${cuenta.plan.name}${cuenta.plan.priceUsd === null ? '' : `, $${cuenta.plan.priceUsd} al mes`}.`);
    });
  const planSrc =
    p.source === 'tablero' ? (
      <>
        <span className="aj-ov">● Cambiado en el tablero</span>
        <button data-ajplanreset={a} onClick={() => save({ plan: null })}>
          Volver al de por defecto ({def.name})
        </button>
      </>
    ) : (
      <span>Por defecto: {def.name}</span>
    );
  const priceSrc =
    list === null ? (
      <span>{p.name} no tiene precio de lista: pon lo que pagan al mes.</span>
    ) : p.priceUsd === list ? (
      <span>El de lista de {p.name}</span>
    ) : (
      <>
        <span>
          El de lista de {p.name} es {usd(list)}
        </span>
        <button data-ajprice={a} data-v="" onClick={() => save({ priceUsd: null })}>
          Usar {usd(list)}
        </button>
      </>
    );
  const update = (cuenta: Account) =>
    queryClient.setQueryData<AccountsData>(['settings', 'accounts'], (x) => x && { ...x, cuentas: x.cuentas.map((y) => (y.account === a ? cuenta : y)) });
  const setToken = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      const { cuenta } = (await ok(client.api.settings.accounts[':account'].token.$post({ param: { account: a }, json: { token } }))) as { cuenta: Account };
      el.value = '';
      update(cuenta);
      shell.toast(`Guardado: ${a} queda conectada con su token.`);
    });
  const removeToken = () =>
    change(async () => {
      if (!confirm(`¿Quitar el token de ${a}? Sus agentes no corren hasta que tenga otro.`)) return;
      const { cuenta } = (await ok(client.api.settings.accounts[':account'].token.remove.$post({ param: { account: a } }))) as { cuenta: Account };
      update(cuenta);
      shell.toast(`Quitado: ${a} queda sin token.`);
    });
  const tokenSrc = c.tokenSet ? (
    <>
      <span className="ok-t">● Conectada</span>
      <button data-ajtokenremove={a} onClick={removeToken}>
        Quitar el token
      </button>
    </>
  ) : (
    <span className="bad">○ Sin token</span>
  );
  const u = c.usage;
  const fresh = (w: UsageWindow | undefined): w is UsageWindow => Boolean(w && Date.parse(w.resetsAt) > Date.now());
  // Out of quota (#508): until when, and which window ran out.
  const q = c.quota?.state === 'exhausted' && c.quota.resetAt ? c.quota : null;
  const out = q ? (
    <>
      <b className="bad">Sin cuota hasta {when(q.resetAt)}</b>
      {q.window ? ` (se agotó ${q.window === 'seven_day' ? 'la semana' : 'la ventana de 5 h'})` : ''}
      {q.resetEstimated ? ', cuando ronin vuelve a probar' : ''} ·{' '}
    </>
  ) : null;
  const now = !u ? (
    <span className="m">Sin uso registrado</span>
  ) : (
    <>
      {out}
      {fresh(u.sevenDay) ? (
        <>
          <b>{pct(u.sevenDay.utilization)}</b> de la semana
        </>
      ) : (
        'La semana se reinició'
      )}{' '}
      · {fresh(u.fiveHour) ? `${pct(u.fiveHour.utilization)} de la ventana de 5 h` : 'ventana de 5 h libre'}
    </>
  );
  return (
    <section className="aj-sec">
      <h2>{a}</h2>
      <p className="aj-d">{c.repos.length ? c.repos.join(', ') : 'Ningún repo la usa ahora; tiene uso registrado.'}</p>
      <div className="aj-card">
        <Row
          label="Plan"
          ctl={
            <select className="aj-in" data-ajplan={a} aria-label={`Plan de ${a}`} defaultValue={p.plan} ref={onCommit((el) => save({ plan: el.value }))}>
              {d.plans.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.priceUsd === null ? '' : ` · $${x.priceUsd}`}
                </option>
              ))}
            </select>
          }
          src={planSrc}
        />
        <Row
          label="Precio al mes"
          desc="En dólares. Se completa con el del plan."
          ctl={
            <>
              <span className="aj-unit pre">$</span>
              <input
                className="aj-num"
                type="number"
                min="0"
                step="1"
                data-ajprice={a}
                defaultValue={p.priceUsd ?? ''}
                placeholder="—"
                aria-label={`Precio al mes de ${a}`}
                ref={onCommit((el) => {
                  const value = Number(el.value);
                  save({ priceUsd: el.value.trim() === '' ? null : Number.isFinite(value) ? value : NaN });
                })}
              />
              <span className="aj-unit">al mes</span>
            </>
          }
          src={priceSrc}
        />
        <Row
          label="Token"
          desc={
            <>
              Con el que corren sus agentes; dura un año. Sácalo con <code>docker compose exec ronin claude setup-token</code> y pégalo aquí. No se vuelve a
              mostrar.
            </>
          }
          ctl={
            <input
              className="aj-in mono"
              type="password"
              autoComplete="off"
              spellCheck={false}
              data-ajtoken={a}
              placeholder={c.tokenSet ? 'Pegar otro token' : 'sk-ant-oat…'}
              aria-label={`Token de ${a}`}
              ref={onCommit(setToken)}
            />
          }
          src={tokenSrc}
        />
        <Row
          label="Uso ahora"
          desc={
            u
              ? `Lo que dijo la última corrida de ronin, ${ago(u.measuredAt)}. Cuenta todo lo que usa la cuenta, no solo ronin.`
              : 'Aparece con la primera corrida de ronin en esta cuenta.'
          }
          ctl={<span>{now}</span>}
        />
        <Row
          label="Configuración"
          ctl={<span className="aj-ro">{c.claudeConfigDir || '~/.claude (la de Claude Code por defecto)'}</span>}
          src={
            <>
              <span className="aj-env">repos.json</span>
              <code>claudeConfigDir</code>
              <span>· se cambia en el archivo</span>
            </>
          }
        />
        {c.apiFallbacks.map((f) => (
          <Fallback key={f.repo} f={f} account={a} />
        ))}
      </div>
    </section>
  );
}

const cents = (usd: number) => `$${usd.toFixed(2)}`;

// One repo's API fallback: the cap and the model are repos.json's; only the
// counter is reset here.
function Fallback({ f, account }: { f: ApiFallback; account: string }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const [owner, name] = f.repo.split('/');
  const reset = () =>
    change(async () => {
      if (
        !confirm(`¿Reiniciar lo gastado por API de ${f.repo}? Vuelve a tener ${cents(f.maxUsd)} para gastar. Hazlo después de recargar los créditos de la key.`)
      )
        return;
      const { fallback } = (await ok(client.api.settings['api-budget'][':owner'][':name'].reset.$post({ param: { owner: owner!, name: name! } }))) as {
        fallback: ApiFallback;
      };
      queryClient.setQueryData<AccountsData>(
        ['settings', 'accounts'],
        (x) =>
          x && {
            ...x,
            cuentas: x.cuentas.map((y) => (y.account === account ? { ...y, apiFallbacks: y.apiFallbacks.map((g) => (g.repo === f.repo ? fallback : g)) } : y)),
          },
      );
      shell.toast(`Reiniciado: ${f.repo} vuelve a tener ${cents(f.maxUsd)} por API.`);
    });
  const used = f.maxUsd ? f.spentUsd / f.maxUsd : 0;
  const desc = (
    <>
      Si la cuota se corta a mitad de una corrida de {f.repo}, ronin la termina con la API key en {f.model}.{' '}
      {f.resetAt
        ? `Desde ${new Date(f.resetAt).toLocaleDateString('es', { dateStyle: 'medium' })}${f.resetBy ? `, cuando ${f.resetBy} lo reinició` : ''}.`
        : 'Desde que se configuró.'}
    </>
  );
  const src = (
    <>
      {f.keySet ? null : <span className="bad">● La variable no está en .env: no hay respaldo.</span>}
      <span>La key está en</span>
      <code>{f.apiKeyEnv}</code>
      <span>· la key, el modelo y el tope se eligen en</span>
      <SectionLink to="repos">Repos</SectionLink>
      <button data-ajapireset={f.repo} onClick={reset}>
        Reiniciar lo gastado
      </button>
    </>
  );
  return (
    <Row
      label={`Respaldo por API · ${f.repo}`}
      desc={desc}
      ctl={
        <span className={`meter${used >= 0.8 ? ' hot' : ''}`}>
          <span className="m">
            <span className={used >= 0.8 ? 'hot' : ''} style={{ width: `${Math.min(100, used * 100)}%` }} />
          </span>
          <b>
            {cents(f.spentUsd)} de {cents(f.maxUsd)}
          </b>
        </span>
      }
      src={src}
    />
  );
}
