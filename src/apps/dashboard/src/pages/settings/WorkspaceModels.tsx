import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { LEVEL_NAME, LEVELS, levelModelText, modelOfLevel, type Level } from '@apps/dashboard/src/lib/levels.js';
import { Row, Sec, useChange } from './parts.js';
import type { ModelsPage } from './model.js';
import type { Data } from './Settings.js';
import { DefaultAgent } from './components/Integrations/DefaultAgent.js';
import { AccountLevels } from './components/Models/AccountLevels.js';
import { Exceptions } from './components/WorkspaceModels/Exceptions.js';

// Ajustes → Workspaces → <workspace> → Agente y modelos (#1137): the agent
// that runs its tasks, the level they run with, what each level is in each
// of its agents' accounts, and the tasks that run with another level.

export const modelsPageKey = (slug: string) => ['settings', 'models-page', slug];

export function useModelsPage(slug: string) {
  return useQuery({
    queryKey: modelsPageKey(slug),
    queryFn: () => ok(client.api.settings.workspaces[':slug'].models.$get({ param: { slug } })) as Promise<unknown> as Promise<ModelsPage>,
  });
}

export function WorkspaceModels({ data, slug }: { data: Data; slug: string }) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const query = useModelsPage(slug);
  if (query.error) return <p className="bad">{(query.error as Error).message}</p>;
  if (!query.data) return <div className="empty">Cargando…</div>;

  const page = query.data;
  const agent = page.agents.find((a) => a.default) ?? page.agents[0];
  const reload = () => queryClient.invalidateQueries({ queryKey: modelsPageKey(slug) });
  const put = (next: unknown) => queryClient.setQueryData(modelsPageKey(slug), next as ModelsPage);
  const setLevel = (level: Level) =>
    change(async () => {
      if (level === page.level) return;
      put(await ok(client.api.settings.workspaces[':slug'].models.$post({ param: { slug }, json: { level } })));
      shell.toast(`Guardado: las tareas de ${page.name} corren con ${LEVEL_NAME[level]}.`);
    });

  return (
    <>
      <p className="lead">Con qué corren las tareas de {page.name}.</p>
      <DefaultAgent data={data} slug={slug} />
      <Sec title="Nivel">
        <Row
          label="Nivel por defecto"
          desc={
            <>
              Todas las tareas corren con este nivel, salvo las excepciones.
              {agent ? ` Hoy es ${LEVEL_NAME[page.level]} · ${levelModelText(modelOfLevel(agent.levels, page.level))}.` : null}
            </>
          }
          ctl={
            <span className="seg" role="group" aria-label={`Nivel por defecto de ${page.name}`} data-ajwslevel>
              {LEVELS.map((level) => (
                <button key={level} aria-pressed={page.level === level} onClick={() => void setLevel(level)}>
                  {LEVEL_NAME[level]}
                </button>
              ))}
            </span>
          }
        />
      </Sec>
      {page.agents.map((a) => (
        <AccountLevels
          key={a.id}
          integration={a.integration}
          account={a.account}
          name={a.account.startsWith('gateway-') ? a.name : undefined}
          levels={a.levels}
          onSaved={reload}
        />
      ))}
      <Exceptions page={page} put={put} />
    </>
  );
}
