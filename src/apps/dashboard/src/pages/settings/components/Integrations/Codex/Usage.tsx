import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { dayMonth, hhmm, pct, when } from '@apps/dashboard/src/lib/format.js';
import { windowName } from '@apps/dashboard/src/shell/CodexMeter.js';
import { ago } from '@ui/time.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { CodexAccount, CodexAccounts, CodexWindow } from '@apps/dashboard/src/pages/settings/model.js';
import { MODELS_KEY } from '@apps/dashboard/src/pages/settings/components/Models/useAgentModels.js';
import { useCodexCall } from './Login.js';

// La cuenta y su uso (#1019): its plan, as Codex says it, and Uso ahora,
// one row per window its plan has (#1007). Actualizar and Volver a probar
// ask codex for the windows (account/rateLimits/read) and the models
// (model/list), which spend no quota: with quota, the account takes tasks
// again.

const DAY = 1_440;

// «Ventana de 5 h», «Semana», «Ventana de 30 días».
export const windowTitle = (w: CodexWindow) => (w.minutes === 10_080 ? 'Semana' : `Ventana de ${windowName(w.minutes)}`);

const resetText = (w: CodexWindow) =>
  !w.resetsAt ? '' : w.minutes !== null && w.minutes < DAY ? `a las ${hhmm(w.resetsAt)}` : `el ${dayMonth(w.resetsAt)} a las ${hhmm(w.resetsAt)}`;

const fresh = (w: CodexWindow) => Boolean(w.resetsAt && Date.parse(w.resetsAt) > Date.now());

function Windows({ windows }: { windows: CodexWindow[] }) {
  return (
    <div className="cx-wins">
      {windows.map((w) => {
        const used = fresh(w) ? w.utilization : 0;
        const tone = used >= 1 ? 'crit' : used >= 0.8 ? 'warn' : '';
        return (
          <div key={`${w.minutes}`} className="cx-win" data-intcodexwindow={w.minutes ?? ''}>
            <div>{windowTitle(w)}</div>
            <div className="bar">
              <i className={tone} style={{ width: `${Math.min(100, used * 100)}%` }} />
            </div>
            <div>
              <b>{pct(used)}</b> <small>· {fresh(w) ? `se reinicia ${resetText(w)}` : 'se reinició'}</small>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function CodexUsage({ a, repos }: { a: CodexAccount; repos: string[] }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const call = useCodexCall();
  const [measuring, setMeasuring] = useState(false);
  const q = a.quota;
  const out = q?.state === 'exhausted' && q.resetAt ? q : null;
  const lost = Boolean(a.lostAt || !a.signedIn);

  const measure = async (retry: boolean) => {
    setMeasuring(true);
    const next = (await call(
      () => ok(client.api.settings.codex[':account'].quota.$post({ param: { account: a.account } })),
      'No se pudo medir.',
    )) as CodexAccounts | null;
    setMeasuring(false);
    if (!next) return;

    queryClient.setQueryData(['settings', 'codex'], next);
    // Its models came with the windows (#1019).
    void queryClient.invalidateQueries({ queryKey: MODELS_KEY });
    const now = next.accounts.find((x) => x.account === a.account)?.quota;
    const first = now?.windows.find(fresh);
    if (now?.state === 'exhausted') shell.toast(`${a.account} sigue sin cuota${now.resetAt ? ` hasta ${when(now.resetAt)}` : ''}.`);
    else if (retry) shell.toast(`Hay cuota: la cuenta ${a.account} vuelve a tomar tareas.`);
    else shell.toast(first ? `Medido: ${pct(first.utilization)} de la ${windowTitle(first).toLowerCase()}.` : 'Medido.');
  };

  let desc;
  let ctl = null;
  if (measuring) {
    desc = 'Preguntándole a Codex, sin gastar cuota…';
    ctl = (
      <button className="btn-s" disabled>
        {out ? 'Volver a probar' : 'Actualizar'}
      </button>
    );
  } else if (lost) desc = `Sin sesión no se puede medir.${q?.measuredAt ? ` La última medición fue ${ago(q.measuredAt)}.` : ''}`;
  else {
    if (out)
      desc = (
        <>
          <span className="bad">● Sin cuota</span> hasta {when(out.resetAt)}
          {out.resetEstimated ? ', cuando ronin vuelve a probar' : ''}.{q?.measuredAt ? ` Lo midió Codex ${ago(q.measuredAt)}.` : ''}
        </>
      );
    else if (!q?.windows.length) desc = 'Todavía no hay medición: se toma al terminar su primera corrida, o con Actualizar.';
    else desc = `Lo que midió Codex ${ago(q.measuredAt)}. Cuenta todo lo que usa la cuenta, no solo ronin.`;
    ctl = (
      <button className={out ? 'btn-s primary' : 'btn-s'} data-intcodexmeasure={a.account} onClick={() => void measure(Boolean(out))}>
        {out ? 'Volver a probar' : 'Actualizar'}
      </button>
    );
  }

  return (
    <section className="aj-sec">
      <h3 className="aj-h3">Codex · {a.account}</h3>
      <p className="aj-d">{repos.length ? repos.join(', ') : 'Ningún repositorio la usa ahora.'}</p>
      <div className="aj-card">
        <Row
          label="Plan"
          ctl={<span className="aj-ro">{a.plan ?? '—'}</span>}
          src={<span>Lo dice Codex. No informa el costo de sus corridas, así que Métricas no las cuenta en dólares.</span>}
        />
        <Row label="Uso ahora" desc={desc} ctl={ctl} wide={!measuring && !lost && q?.windows.length ? <Windows windows={q.windows} /> : undefined} />
      </div>
    </section>
  );
}
