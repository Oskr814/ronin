import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { JiraProject } from './JiraProject.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { TrackerStates } from './TrackerStates.js';
import { keyOf, queryOf } from './query.js';

// JIRA Cloud in the workspace (#501): the connection (a site, with a
// person's e-mail and API token, the installation's, shared by the
// workspaces that connect the same ones), the workspace's project, and
// choosing it for the workspace's issues. As Linear's page.
export function Jira({ x }: { x: IntegrationsData }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const words = useCommonWords(x.issues?.repos ?? x.code?.repos);
  const view = useSettingsView().workspace;
  const workspace = view || null;
  const put = (next: IntegrationsData) => queryClient.setQueryData(keyOf(workspace), next);
  const jira = x.jira ?? { connections: [], scope: null };
  const current = jira.connections[0] ?? null;
  const site = useRef<HTMLInputElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);

  const connect = () =>
    change(async () => {
      const json = { site: site.current?.value.trim() ?? '', email: email.current?.value.trim() ?? '', token: token.current?.value.trim() ?? '' };
      if (!json.site || !json.email || !json.token) return shell.toast('Faltan el sitio, el correo o el token.');
      const next = (await ok(client.api.settings.integrations.jira.key.$post({ ...queryOf(workspace), json }))) as unknown as IntegrationsData;
      put(next);
      shell.toast(
        next.jira?.scope
          ? `Guardado: JIRA queda conectado, con el proyecto ${next.jira.scope.projectKey}.`
          : 'Guardado: falta elegir el proyecto de este workspace.',
      );
    });
  const setProject = (project: string) =>
    change(async () => {
      if (!current || !project) return;
      const next = (await ok(
        client.api.settings.integrations.jira.project.$post({ ...queryOf(workspace), json: { connection: current.id, project } }),
      )) as unknown as IntegrationsData;
      put(next);
      shell.toast(`Guardado: el proyecto es ${next.jira?.scope?.projectName ?? ''}.`);
    });
  const setType = (type: string) =>
    change(async () => {
      if (!current || !type) return;
      const next = (await ok(
        client.api.settings.integrations.jira.type.$post({ ...queryOf(workspace), json: { connection: current.id, type } }),
      )) as unknown as IntegrationsData;
      put(next);
      shell.toast(`Guardado: las incidencias se crean como ${next.jira?.types?.find((t) => t.default)?.name ?? ''}.`);
    });
  const types = jira.types ?? [];
  const inUse = x.issues?.integration === 'jira';
  const chooseJira = () =>
    change(async () => {
      const next = (await ok(client.api.settings.integrations.issues.jira.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(
        next.ready
          ? `Listo: las incidencias son las del proyecto ${next.jira?.scope?.projectKey ?? ''} de JIRA. Se toma trabajo desde el próximo tick.`
          : `Listo: las incidencias son las de JIRA. Falta todavía ${missingText(next.missing)}.`,
      );
    });
  const stopJira = () =>
    change(async () => {
      if (!confirm('¿Dejar de usar JIRA para las incidencias? No se toma trabajo hasta que se elija otra integración de issues.')) return;
      put((await ok(client.api.settings.integrations.issues.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: sin integración de issues, no se toma trabajo.');
    });
  const remove = () =>
    change(async () => {
      if (
        !confirm(
          inUse
            ? '¿Quitar JIRA de este workspace? Sus incidencias son las de JIRA: no se toma trabajo hasta que se conecte otra vez o se elija otra integración.'
            : '¿Quitar JIRA de este workspace?',
        )
      )
        return;
      put((await ok(client.api.settings.integrations.jira.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: el workspace queda sin JIRA.');
    });
  const status = (c: (typeof jira.connections)[number]) =>
    !c.credential ? (
      <span className="bad">○ Sin token</span>
    ) : c.check?.ok ? (
      <span className="ok-t">● Responde</span>
    ) : (
      <span className="bad">○ {c.check?.error ?? 'No responde'}</span>
    );
  const disabled = !x.key;

  return (
    <>
      <p className="lead">
        Las incidencias de un proyecto de JIRA Cloud. La conexión es de la instalación: un sitio, con el correo y el API token de una persona, cifrados en la
        base. En JIRA se escribe como esa persona. Los workspaces que conectan el mismo sitio y la misma persona comparten la conexión, y cada uno elige su
        proyecto.
      </p>
      {current?.credential && current.check?.ok ? null : (
        <TourTip step="issues" title="Conecta JIRA">
          Con el correo de la cuenta y un API token de id.atlassian.com.
        </TourTip>
      )}
      <Sec
        title="Conexión"
        lead="Un API token de la cuenta de Atlassian (id.atlassian.com → Seguridad → API tokens). Se prueba contra JIRA antes de guardarlo. Para usar otro, quita el actual."
      >
        {current?.credential ? (
          <Row
            label={current.site ?? current.name}
            desc={
              <>
                {status(current)}
                {current.check?.account ? ` · el token de ${current.check.account.name}.` : null}
              </>
            }
            ctl={
              <button className="btn-s" data-intjiraremove disabled={disabled} onClick={() => void remove()}>
                Quitar
              </button>
            }
          />
        ) : (
          <>
            <Row
              label="Sitio"
              ctl={
                <input
                  ref={site}
                  className="aj-in mono"
                  type="url"
                  spellCheck={false}
                  placeholder="https://<nombre>.atlassian.net"
                  aria-label="Sitio de JIRA"
                  data-intjirasite
                  disabled={disabled}
                />
              }
            />
            <Row
              label="Correo"
              ctl={
                <input
                  ref={email}
                  className="aj-in"
                  type="email"
                  autoComplete="off"
                  aria-label="Correo de la cuenta de Atlassian"
                  data-intjiraemail
                  disabled={disabled}
                />
              }
            />
            <Row
              label="API token"
              ctl={
                <input
                  ref={token}
                  className="aj-in mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="API token de JIRA"
                  data-intjiratoken
                  disabled={disabled}
                />
              }
            />
            <Row
              label=""
              ctl={
                <button className="btn-s primary" data-intjiraconnect disabled={disabled} onClick={() => void connect()}>
                  Conectar
                </button>
              }
            />
          </>
        )}
      </Sec>
      {current?.check?.projects?.length && !jira.scope ? (
        <TourTip step="issues" title="Elige el proyecto">
          De ahí salen las incidencias de este workspace.
        </TourTip>
      ) : null}
      {current?.check?.projects?.length ? (
        <Sec title="Proyecto" lead="De dónde salen las incidencias de este workspace.">
          <Row
            label="Proyecto"
            desc={current.site ? `De ${current.site}.` : undefined}
            ctl={<JiraProject projects={current.check.projects} value={jira.scope?.projectKey ?? null} onChoose={(key) => void setProject(key)} />}
          />
        </Sec>
      ) : null}
      {jira.scope && types.length ? (
        <Sec title="Tipo de incidencia" lead={`Los tipos que el proyecto deja crear: ${types.map((t) => t.name).join(', ')}. Sin épicas ni subtareas.`}>
          <Row
            label="Tipo por defecto"
            desc="El de las incidencias que crea ronin: un pedido del portal, un hallazgo de una exploración, lo que pide una reunión. Al crear una en el tablero se puede elegir otro."
            ctl={
              <select
                className="aj-in"
                aria-label="Tipo por defecto"
                data-intjiratype
                value={types.find((t) => t.default)?.id ?? ''}
                onChange={(event) => void setType(event.target.value)}
              >
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            }
          />
        </Sec>
      ) : null}
      {jira.scope && jira.states ? (
        <TrackerStates tracker="jira" connection={jira.scope.connectionId} states={jira.states} types={types.map((t) => t.name)} label="ronin:discarded" />
      ) : null}
      {jira.scope && current?.check?.ok ? (
        <TourTip step="issues" title="Usa JIRA">
          Desde ahí se delega, y ahí se refleja cómo avanza cada incidencia.
        </TourTip>
      ) : null}
      <Sec title="Incidencias">
        <Row
          label="Usar JIRA para las incidencias"
          desc={
            inUse
              ? `Las incidencias del workspace son las del proyecto ${jira.scope?.projectKey ?? ''}: ahí se refleja su estado, ${words.change.the} y los bloqueos.`
              : x.issues
                ? `Las incidencias vienen de ${x.issues.name}: para usar las de JIRA, primero hay que dejar de usar esa.`
                : jira.scope
                  ? `Las del proyecto ${jira.scope.projectKey}: se delegan desde el tablero, y en JIRA se refleja su estado, ${words.change.the} y los bloqueos. No se elige sola.`
                  : 'Hace falta conectar JIRA y elegir el proyecto de este workspace.'
          }
          ctl={
            inUse ? (
              <button className="btn-s" data-intjirastop onClick={() => void stopJira()}>
                Dejar de usar
              </button>
            ) : (
              <button className="btn-s primary" data-intjiraissues disabled={!jira.scope || Boolean(x.issues)} onClick={() => void chooseJira()}>
                Usar JIRA
              </button>
            )
          }
        />
      </Sec>
    </>
  );
}
