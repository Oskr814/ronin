import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { keyOf, queryOf } from './query.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { TrackerStates } from './TrackerStates.js';
import { TokenField } from '@apps/dashboard/src/pages/settings/TokenField.js';

// Linear in the workspace (#501): the connection (one per Linear
// organization, the installation's, shared by the workspaces that use it),
// and the workspace's team. Choosing Linear for its issues comes when ronin
// can take work from it.
export function Linear({ x }: { x: IntegrationsData }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const words = useCommonWords(x.issues?.repos ?? x.code?.repos);
  const view = useSettingsView().workspace;
  const workspace = view || null;
  const put = (next: IntegrationsData) => queryClient.setQueryData(keyOf(workspace), next);
  const linear = x.linear ?? { connections: [], scope: null, suggested: null };
  // The workspace's connection (#713): one, of one Linear organization.
  const current = linear.connections[0] ?? null;

  const setKey = (el: HTMLInputElement) =>
    change(async () => {
      const key = el.value.trim();
      if (!key) return;
      el.disabled = true;
      const next = (await ok(client.api.settings.integrations.linear.key.$post({ ...queryOf(workspace), json: { key } }))) as unknown as IntegrationsData;
      el.value = '';
      put(next);
      shell.toast(
        next.linear?.scope
          ? `Guardado: Linear queda conectado, con el equipo ${next.linear.scope.teamKey}.`
          : 'Guardado: falta elegir el equipo de este workspace.',
      );
    });
  const setTeam = (team: string) =>
    change(async () => {
      if (!current || !team) return;
      const next = (await ok(
        client.api.settings.integrations.linear.team.$post({ ...queryOf(workspace), json: { connection: current.id, team } }),
      )) as unknown as IntegrationsData;
      put(next);
      shell.toast(`Guardado: el equipo es ${next.linear?.scope?.teamName ?? ''}.`);
    });
  // "Usar Linear" (#501, B6c): the workspace's issues on its team.
  const inUse = x.issues?.integration === 'linear';
  const chooseLinear = () =>
    change(async () => {
      const next = (await ok(client.api.settings.integrations.issues.linear.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(
        next.ready
          ? `Listo: los issues son los del equipo ${next.linear?.scope?.teamKey ?? ''} de Linear. Se toma trabajo desde el próximo tick.`
          : `Listo: los issues son los de Linear. Falta todavía ${missingText(next.missing)}.`,
      );
    });
  const stopLinear = () =>
    change(async () => {
      if (!confirm('¿Dejar de usar Linear para los issues? No se toma trabajo hasta que se elija otra integración de issues.')) return;
      put((await ok(client.api.settings.integrations.issues.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: sin integración de issues, no se toma trabajo.');
    });

  const removeKey = () =>
    change(async () => {
      if (
        !confirm(
          inUse
            ? '¿Quitar Linear de este workspace? Sus issues son los de Linear: no se toma trabajo hasta que conectes otra key o elijas otra integración.'
            : '¿Quitar Linear de este workspace? Sus repositorios dejan de leer ciclos, proyectos y personas de Linear.',
        )
      )
        return;
      put((await ok(client.api.settings.integrations.linear.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: el workspace queda sin Linear.');
    });
  const status = (c: (typeof linear.connections)[number]) =>
    !c.credential ? (
      <span className="bad">○ Sin key</span>
    ) : c.check?.ok ? (
      <span className="ok-t">● Responde</span>
    ) : (
      <span className="bad">○ {c.check?.error ?? 'No responde'}</span>
    );
  const keyInput = <TokenField label="API key de Linear" placeholder="lin_api_…" data-intlinearkey disabled={!x.key} onSave={(el) => void setKey(el)} />;

  return (
    <>
      <p className="lead">
        Los issues de un equipo de Linear. La conexión es de la instalación, una por organización de Linear, con su API key cifrada en la base: la comparten los
        workspaces que la usan, y cada uno elige su equipo. Con el equipo elegido, todos sus repositorios usan esta conexión también para los ciclos, los
        proyectos, las reuniones y las exploraciones.
      </p>
      {current?.credential && current.check?.ok ? null : (
        <TourTip step="issues" title="Conecta Linear">
          Con una API key personal, de Settings → Security & access.
        </TourTip>
      )}
      <Sec
        title="Conexión"
        lead="Una API key personal de Linear (Settings → Security & access → API keys), de una sola organización. Se prueba contra Linear antes de guardarla. Para usar otra, quita la actual."
      >
        {current ? (
          <Row
            label={current.check?.org ? current.check.org.name : current.name}
            desc={
              <>
                {status(current)}
                {current.check?.user ? ` · la key de ${current.check.user}.` : null}
              </>
            }
            ctl={
              current.credential ? (
                <button className="btn-s" data-intlinearremove disabled={!x.key} onClick={() => void removeKey()}>
                  Quitar
                </button>
              ) : (
                keyInput
              )
            }
          />
        ) : (
          <Row label="Conectar" desc="Con la key se leen los equipos a los que da acceso." ctl={keyInput} />
        )}
      </Sec>
      {current?.check?.teams?.length && !linear.scope ? (
        <TourTip step="issues" title="Elige el equipo">
          De ahí salen los issues de este workspace.
        </TourTip>
      ) : null}
      {current?.check?.teams?.length ? (
        <Sec title="Equipo" lead="De dónde salen los issues de este workspace.">
          <Row
            label="Equipo"
            desc={current.check.org ? `De ${current.check.org.name}.` : undefined}
            ctl={
              <select
                className="aj-in"
                aria-label="Equipo de Linear"
                data-intlinearteam
                value={linear.scope?.teamId ?? ''}
                onChange={(event) => void setTeam(event.target.value)}
              >
                {linear.scope ? null : <option value="">Elegir…</option>}
                {current.check.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.key})
                  </option>
                ))}
              </select>
            }
          />
        </Sec>
      ) : null}
      {linear.scope && linear.states ? (
        <TrackerStates tracker="linear" connection={linear.scope.connectionId} states={linear.states} types={[]} label={null} />
      ) : null}
      {linear.scope && current?.check?.ok ? (
        <TourTip step="issues" title="Usa Linear">
          Desde ahí se delega, y ahí se refleja cómo avanza cada issue.
        </TourTip>
      ) : null}
      <Sec title="Issues">
        <Row
          label="Usar Linear para los issues"
          desc={
            inUse
              ? `Los issues del workspace son los del equipo ${linear.scope?.teamKey ?? ''}: ahí se refleja su estado, ${words.change.the} y los bloqueos.`
              : x.issues
                ? `Los issues vienen de ${x.issues.name}: para usar los de Linear, primero hay que dejar de usar esa.`
                : linear.scope
                  ? `Los issues del equipo ${linear.scope.teamKey}: se delegan desde el tablero, y en Linear se refleja su estado, ${words.change.the} y los bloqueos. No se elige sola.`
                  : 'Hace falta conectar Linear y elegir el equipo de este workspace.'
          }
          ctl={
            inUse ? (
              <button className="btn-s" data-intlinearremove onClick={() => void stopLinear()}>
                Dejar de usar
              </button>
            ) : (
              <button className="btn-s primary" data-intlinearissues disabled={!linear.scope || Boolean(x.issues)} onClick={() => void chooseLinear()}>
                Usar Linear
              </button>
            )
          }
        />
      </Sec>
    </>
  );
}
