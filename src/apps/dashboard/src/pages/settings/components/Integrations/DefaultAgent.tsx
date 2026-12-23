import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { AGENT_NAME } from '@apps/dashboard/src/lib/levels.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';

// The workspace's default agent (#1019, #1302): the connection that runs
// its tasks when nobody chooses another. On the Claude page, the Codex one
// and Agente y modelos, the same: one of the connections it has, of any
// agent; the others stay connected, to choose in the chat and when delegating.

export function DefaultAgent({ data, slug }: { data: Data; slug: string }) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  if (!w?.agents.length) return null;

  const current = w.agents.find((a) => a.default);
  const how = (a: (typeof w.agents)[number]) => (a.kind === 'gateway' ? 'gateway' : (AGENT_NAME[a.integration] ?? a.integration));
  const choose = (id: string) =>
    change(async () => {
      const connection = w.agents.find((a) => a.id === id);
      if (!connection || connection.default) return;
      const next = await ok(client.api.settings.workspaces[':slug'].agents.$post({ param: { slug }, json: { connection: connection.id, default: true } }));
      queryClient.setQueryData(['settings', 'workspaces'], next);
      void queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] });
      void queryClient.invalidateQueries({ queryKey: ['settings', 'models-page'] });
      shell.toast(`Guardado: ${connection.name} corre las tareas de ${w.name} cuando nadie elige otra conexión.`);
    });

  return (
    <Sec title={`Agente en ${w.name}`}>
      <Row
        label="Agente por defecto"
        desc={
          current
            ? 'Corre las tareas cuando nadie elige otra conexión. En el chat y al delegar se puede elegir cualquiera de las conectadas.'
            : 'Ninguno: elige cuál corre sus tareas.'
        }
        ctl={
          <select
            className="aj-in"
            aria-label={`Agente por defecto de ${w.name}`}
            value={current?.id ?? ''}
            onChange={(e) => void choose(e.target.value)}
            data-intdefaultagent
          >
            {current ? null : <option value="">Elegir una conexión</option>}
            {w.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({how(a)})
              </option>
            ))}
          </select>
        }
      />
    </Sec>
  );
}
