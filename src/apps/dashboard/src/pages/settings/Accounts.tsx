import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { pct, when } from '@apps/dashboard/src/lib/format.js';
import { ago } from '@ui/time.js';
import { onCommit, Row, useChange } from './parts.js';
import type { Account, Accounts as AccountsData, UsageWindow } from './model.js';

// The Claude accounts (#234), the agents of Integraciones (#501): the plan
// each account pays, for Métricas → Suscripción; the token its runs go on,
// pasted here and never shown again (only whether there is one).

const usd = (n: number | null) => (n === null ? '—' : `$${n}`);

// In Integraciones → Claude (#501; it was the section Cuentas de Claude):
// one card per account, each an agent connection.
// `only`: the accounts to show (a workspace's); `tokens`: whether each card
// takes its token (a workspace's Claude page takes it above, #713).
export function AccountCards({ d, only, tokens = true }: { d: AccountsData | undefined; only?: string[]; tokens?: boolean }) {
  if (!d) return <div className="empty">Cargando las cuentas…</div>;
  if (!d.cuentas.length)
    return (
      <div className="aj-card">
        <div className="aj-row">
          <span className="m">Ningún repositorio tiene cuenta todavía.</span>
        </div>
      </div>
    );
  return (
    <>
      {d.cuentas
        .filter((c) => !only || only.includes(c.account))
        .map((c) => (
          <Card key={c.account} c={c} d={d} tokens={tokens} />
        ))}
    </>
  );
}

// What the plan of an account is for, said once above the cards.
export const plansLead = (d: AccountsData | undefined) => {
  const def = d?.plans.find((p) => p.id === 'max5');
  return def ? ` El plan sirve para calcular en Métricas cuánto rinde cada una; una cuenta sin elegir cuenta como ${def.name} (${usd(def.priceUsd)}).` : '';
};

function Card({ c, d, tokens }: { c: Account; d: AccountsData; tokens: boolean }) {
  // One person on their machine (#503, #617): claude runs there, not in the container.
  const personal = useSnapshot().install?.people === 'one';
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
  // A token changes what Integraciones says is missing (#501): read again.
  const update = (cuenta: Account) => {
    queryClient.setQueryData<AccountsData>(['settings', 'accounts'], (x) => x && { ...x, cuentas: x.cuentas.map((y) => (y.account === a ? cuenta : y)) });
    void queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] });
  };
  const setToken = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      el.disabled = true;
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
      <h3 className="aj-h3">Claude · {a}</h3>
      <p className="aj-d">{c.repos.length ? c.repos.join(', ') : 'Ningún repositorio la usa ahora; tiene uso registrado.'}</p>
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
        {tokens ? (
          <Row
            label="Token"
            desc={
              <>
                Con el que corren sus agentes; dura un año. Sácalo con{' '}
                <code>{personal ? 'claude setup-token' : 'docker compose exec ronin claude setup-token'}</code>
                {personal ? ', en tu máquina,' : ''} y pégalo aquí. No se vuelve a mostrar.
              </>
            }
            ctl={
              c.tokenSet ? null : (
                <input
                  className="aj-in mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  data-ajtoken={a}
                  placeholder="sk-ant-oat…"
                  aria-label={`Token de ${a}`}
                  ref={onCommit(setToken)}
                />
              )
            }
            src={tokenSrc}
          />
        ) : null}
        <Row
          label="Uso ahora"
          desc={
            u
              ? `Lo que dijo la última corrida de ronin, ${ago(u.measuredAt)}. Cuenta todo lo que usa la cuenta, no solo ronin.`
              : 'Aparece con la primera corrida de ronin en esta cuenta.'
          }
          ctl={<span>{now}</span>}
        />
        {/* In a workspace, its account is only its token (#713). */}
        {tokens ? (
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
        ) : null}
      </div>
    </section>
  );
}
