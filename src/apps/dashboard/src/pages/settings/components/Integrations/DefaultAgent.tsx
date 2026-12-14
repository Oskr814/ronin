import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';

// The workspace's default agent (#1019): what runs its tasks when nobody
// chooses another. On the Claude page and on the Codex one, the same: a
// choice between the agents it has connected; the other stays connected.

const AGENTS = [
  { integration: 'claude', name: 'Claude' },
  { integration: 'codex', name: 'Codex' },
] as const;

export function DefaultAgent({ data, slug }: { data: Data; slug: string }) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  if (!w?.agents.length) return null;

  const of = (integration: string) => {
    const mine = w.agents.filter((a) => a.integration === integration);
    return mine.find((a) => a.default) ?? mine[0];
  };
  const current = AGENTS.find((a) => of(a.integration)?.default);
  const other = AGENTS.find((a) => a !== current);
  const choose = (agent: (typeof AGENTS)[number]) =>
    change(async () => {
      const connection = of(agent.integration);
      if (!connection || connection.default) return;
      const next = await ok(client.api.settings.workspaces[':slug'].agents.$post({ param: { slug }, json: { connection: connection.id, default: true } }));
      queryClient.setQueryData(['settings', 'workspaces'], next);
      void queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] });
      shell.toast(`Guardado: ${agent.name} es el agente por defecto de ${w.name}.`);
    });
  const desc = current
    ? `${current.name} corre las tareas de ${w.name} cuando nadie elige otro agente. ${
        other && of(other.integration) ? `${other.name} sigue conectado, sin esas tareas.` : `Para elegir ${other?.name}, conecta su cuenta en su página.`
      }`
    : 'Ninguno: elige cuál corre sus tareas.';

  return (
    <Sec title={`Agente en ${w.name}`}>
      <Row
        label="Agente por defecto"
        desc={desc}
        ctl={
          <span className="seg" role="group" aria-label={`Agente por defecto de ${w.name}`} data-intdefaultagent>
            {AGENTS.map((a) => (
              <button
                key={a.integration}
                aria-pressed={current === a}
                disabled={!of(a.integration)}
                title={of(a.integration) ? undefined : `${w.name} no tiene una cuenta de ${a.name}`}
                onClick={() => void choose(a)}
              >
                {a.name}
              </button>
            ))}
          </span>
        }
      />
    </Sec>
  );
}
