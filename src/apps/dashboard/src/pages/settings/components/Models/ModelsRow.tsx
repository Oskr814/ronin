import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { ago } from '@ui/time.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { AgentModels } from '@apps/dashboard/src/pages/settings/model.js';
import { MODELS_KEY } from './useAgentModels.js';
import { staleModels } from './ModelSelect.js';

// The row of an account's models (#1019): when they were read, and
// Actualizar, which asks the agent again without spending quota. In the
// runner, like Volver a probar (Accounts/Usage.tsx): the page reads the
// list until it says it was asked after Actualizar.

const POLL_MS = 3_000;
const GIVE_UP_MS = 2 * 60_000;

const freshText = (list: AgentModels): string => {
  const n = list.fresh?.length ?? 0;
  if (!n) return '';

  return n === 1 ? ' Hay 1 nuevo, sin activar.' : ` Hay ${n} nuevos, sin activar.`;
};

// `button`: whether it has its own Actualizar; Codex's page reads them with
// the one of Uso ahora, which asks codex for both at once.
export function ModelsRow({
  integration,
  account,
  agent,
  list,
  button = true,
  none = 'Todavía no se leyeron: se ofrecen opus, sonnet y haiku.',
}: {
  integration: string;
  account: string;
  agent: string;
  list: AgentModels | null;
  button?: boolean;
  // What it says before the first read.
  none?: string;
}) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [askedAt, setAskedAt] = useState<string | null>(null);
  const answered = Boolean(askedAt && list && list.triedAt >= askedAt);

  useEffect(() => {
    if (!askedAt || answered) return;

    const read = () => void queryClient.invalidateQueries({ queryKey: MODELS_KEY });
    const timer = setInterval(read, POLL_MS);
    const giveUp = setTimeout(() => {
      setAskedAt(null);
      shell.toast(`${agent} no respondió con los modelos de ${account}. El log del runner dice por qué.`);
    }, GIVE_UP_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [askedAt, answered, account, agent, queryClient, shell]);

  useEffect(() => {
    if (!answered || !list) return;

    setAskedAt(null);
    // A Claude account's plan is read with its models (#1050).
    if (integration === 'claude') void queryClient.invalidateQueries({ queryKey: ['settings', 'accounts'] });
    if (list.error && list.triedAt !== list.measuredAt) shell.toast(`No se pudieron leer los modelos de ${account}. ${list.error}`);
    else shell.toast(`Listo: ${list.models.length} modelos de ${account}.${freshText(list)}`);
  }, [answered, list, account, shell, integration, queryClient]);

  const ask = async () => {
    try {
      const { askedAt: at } = (await ok(client.api.settings.models[':integration'][':account'].$post({ param: { integration, account } }))) as {
        askedAt: string;
      };
      setAskedAt(at);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      shell.toast(`No se pudieron pedir los modelos. ${(error as Error).message}`);
    }
  };

  const failed = list?.error && list.triedAt !== list.measuredAt ? ` La última vez, ${ago(list.triedAt)}, no se pudieron leer: ${list.error}` : '';
  const desc = askedAt
    ? `Preguntándole a ${agent}, sin gastar cuota…`
    : list?.measuredAt
      ? `Los que tiene la cuenta, según ${agent}, ${ago(list.measuredAt)}.${freshText(list)}${failed}`
      : `${none}${failed}`;

  return (
    <Row
      label="Modelos de la cuenta"
      desc={desc}
      ctl={
        button ? (
          <button className="btn-s" data-ajmodelsread={account} disabled={askedAt !== null} onClick={() => void ask()}>
            Actualizar
          </button>
        ) : null
      }
    />
  );
}

// A notice for the models saved that the account no longer has: runs still ask for them until someone chooses another.
export function StaleModels({ list, values, agent }: { list: AgentModels | null; values: string[]; agent: string }) {
  const stale = staleModels(list?.models, values);
  if (!stale.length) return null;

  return (
    <div className="int-missing" role="status">
      {stale.length === 1 ? (
        <>
          <code>{stale[0]}</code> ya no está entre los modelos de la cuenta, según {agent}. Elige otro.
        </>
      ) : (
        <>
          {stale.map((v, i) => (
            <span key={v}>
              {i ? ', ' : ''}
              <code>{v}</code>
            </span>
          ))}{' '}
          ya no están entre los modelos de la cuenta, según {agent}. Elige otros.
        </>
      )}
    </div>
  );
}
