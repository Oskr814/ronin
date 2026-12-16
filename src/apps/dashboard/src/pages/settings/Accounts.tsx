import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { onCommit, Row, useChange } from './parts.js';
import { UsageRow } from './components/Accounts/Usage.js';
import type { Account, Accounts as AccountsData } from './model.js';

// The Claude accounts (#234), the agents of Integraciones (#501): the plan
// each account pays, as its login says (#1050), for Métricas → Suscripción;
// the token its runs go on, pasted here and never shown again (only whether
// there is one).

// Team and Enterprise are paid apart (#1050): no price.
const PAID_APART = ['team', 'enterprise'];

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
          <Card key={c.account} c={c} tokens={tokens} />
        ))}
    </>
  );
}

// What the plan of an account is for, said once above the cards.
export const PLANS_LEAD = ' El plan de cada una sale de su inicio de sesión y sirve para calcular en Métricas cuánto rinde.';

function Card({ c, tokens }: { c: Account; tokens: boolean }) {
  // One person on their machine (#503, #617): claude runs there, not in the container.
  const personal = useSnapshot().install?.people === 'one';
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const a = c.account;
  const p = c.plan;
  const apart = PAID_APART.includes(p.id);
  const price = p.priceUsd !== null ? `$${p.priceUsd} al mes` : apart ? 'Se paga aparte' : 'Sin precio';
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
      <button data-ajtokenremove={a} onClick={() => void removeToken()}>
        Quitar el token
      </button>
    </>
  ) : (
    <span className="bad">○ Sin token</span>
  );
  return (
    <section className="aj-sec">
      <h3 className="aj-h3">Claude · {a}</h3>
      <p className="aj-d">{c.repos.length ? c.repos.join(', ') : 'Ningún repositorio la usa ahora; tiene uso registrado.'}</p>
      <div className="aj-card">
        <Row
          label="Plan"
          desc="El que dice su inicio de sesión; cambia solo cuando cambia la suscripción."
          ctl={
            <span className="aj-ro" data-ajplan={a}>
              {p.name}
            </span>
          }
          src={<span>{price}</span>}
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
                  ref={onCommit((el) => void setToken(el))}
                />
              )
            }
            src={tokenSrc}
          />
        ) : null}
        <UsageRow c={c} />
        {/* In a workspace, its account is only its token (#713). */}
        {tokens ? <Row label="Configuración" ctl={<span className="aj-ro">{c.claudeConfigDir || '~/.claude (la de Claude Code por defecto)'}</span>} /> : null}
      </div>
    </section>
  );
}
