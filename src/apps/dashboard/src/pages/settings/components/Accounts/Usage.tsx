import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { pct, when } from '@apps/dashboard/src/lib/format.js';
import { ago } from '@ui/time.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Account, UsageWindow } from '@apps/dashboard/src/pages/settings/model.js';

// The row Uso ahora of a Claude account (#234, #508): what the last run
// measured, said on a line of its own under the label (it's long when the
// account is out of quota, #906). While it's out, Volver a probar runs the
// smallest run on the account, which measures it again: a limit reset
// outside ronin is seen without waiting for the reset ronin had.

// How often the page reads the accounts while the probe runs, and for how
// long: the runner starts it within seconds, claude answers in a few more.
const POLL_MS = 3_000;
const GIVE_UP_MS = 3 * 60_000;

const fresh = (w: UsageWindow | undefined): w is UsageWindow => Boolean(w && Date.parse(w.resetsAt) > Date.now());

export function UsageRow({ c }: { c: Account }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [askedAt, setAskedAt] = useState<string | null>(null);
  const a = c.account;
  const u = c.usage;
  // Out of quota (#508): until when, and which window ran out.
  const q = c.quota?.state === 'exhausted' && c.quota.resetAt ? c.quota : null;
  const probe = u?.probe;
  const answered = Boolean(askedAt && probe && probe.at >= askedAt);

  useEffect(() => {
    if (!askedAt || answered) return;

    const read = () => void queryClient.invalidateQueries({ queryKey: ['settings', 'accounts'] });
    const timer = setInterval(read, POLL_MS);
    const giveUp = setTimeout(() => {
      setAskedAt(null);
      shell.toast(`La prueba de ${a} no respondió. El log del runner dice por qué.`);
    }, GIVE_UP_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [askedAt, answered, a, queryClient, shell]);

  useEffect(() => {
    if (!answered || !probe) return;

    setAskedAt(null);
    if (probe.outcome === 'available') shell.toast(`${a} tiene cuota otra vez.`);
    else if (probe.outcome === 'exhausted') shell.toast(`${a} sigue sin cuota${q ? ` hasta ${when(q.resetAt)}` : ''}.`);
    else shell.toast(`No se pudo volver a probar ${a}. ${probe.error ?? ''}`.trim());
  }, [answered, probe, a, q, shell]);

  // Not a change of Ajustes: the page isn't drawn again (it would forget
  // that the probe is running), only the account read until it answers.
  const ask = async () => {
    try {
      const { askedAt: at } = (await ok(client.api.settings.accounts[':account'].quota.probe.$post({ param: { account: a } }))) as { askedAt: string };
      setAskedAt(at);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      shell.toast(`No se pudo volver a probar. ${(error as Error).message}`);
    }
  };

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
    <Row
      label="Uso ahora"
      desc={
        u
          ? `Lo que dijo la última corrida de ronin, ${ago(u.measuredAt)}. Cuenta todo lo que usa la cuenta, no solo ronin.`
          : 'Aparece con la primera corrida de ronin en esta cuenta.'
      }
      ctl={
        q ? (
          <button className="btn-s" data-ajprobe={a} disabled={askedAt !== null} onClick={() => void ask()}>
            {askedAt ? 'Probando…' : 'Volver a probar'}
          </button>
        ) : null
      }
      wide={<span>{now}</span>}
      src={q ? <span>Si el límite se reinició antes, Volver a probar hace una corrida mínima en la cuenta y lee la cuota de nuevo.</span> : undefined}
    />
  );
}
