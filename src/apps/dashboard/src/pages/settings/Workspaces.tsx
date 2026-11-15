import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import { onCommit, Row, Sec, SectionLink, Switch, useChange } from './parts.js';
import type { WorkspaceRow, Workspaces as WorkspacesData } from './model.js';
import type { Data } from './Settings.js';

// Ajustes → Workspaces (#501, the plan of 15 Nov): one installation, several
// teams, each with its repos and its integrations by role (Integraciones).
// The connections are the installation's: two workspaces can share GitHub
// for their code and have each its own issues. `default` is where the
// import puts new repos; it can be renamed, never deleted.

const KEY = ['settings', 'workspaces'];

// "Equipo Contoso" → "equipo-contoso": a slug for the name, editable.
export const slugOf = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

// Whether it takes work, and what it lacks; one without repos has nothing to work on.
function State({ w }: { w: WorkspaceRow }) {
  if (w.ready === null) return <span className="int-chip">Sin repos</span>;
  if (w.ready) return <span className="int-chip ok">● Toma trabajo</span>;
  return <span className="int-chip bad">○ Falta {missingText(w.missing)}</span>;
}

function useWorkspaces() {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  // What the server answers is the list as it is now; Integraciones and the
  // notice read it again.
  const put = (next: WorkspacesData) => {
    queryClient.setQueryData(KEY, next);
    void queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] });
  };
  return { shell, change, put };
}

export function WorkspaceList({ data }: { data: Data }) {
  const { shell, change, put } = useWorkspaces();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const d = data.workspaces;
  if (!d)
    return (
      <>
        <h1>Workspaces</h1>
        <div className="empty">Cargando…</div>
      </>
    );
  if (!d.db)
    return (
      <>
        <h1>Workspaces</h1>
        <p className="lead">
          Los workspaces viven en la base de datos: sin <code>DATABASE_URL</code> hay uno solo, la instalación.
        </p>
      </>
    );

  const finalSlug = slugTouched ? slug : slugOf(name);
  const create = () =>
    change(async () => {
      const next = (await ok(client.api.settings.workspaces.$post({ json: { name: name.trim(), slug: finalSlug } }))) as unknown as WorkspacesData;
      put(next);
      setName('');
      setSlug('');
      setSlugTouched(false);
      shell.toast(`Listo: ${name.trim()} está creado. Ahora sumale sus repos y elegí sus integraciones.`);
      shell.openSettings('workspaces', finalSlug);
    });

  return (
    <>
      <h1>Workspaces</h1>
      <p className="lead">
        Un workspace por equipo: sus repos y sus integraciones (de dónde salen los issues, el código y los agentes). Las conexiones son de la instalación: el
        mismo GitHub sirve a todos para el código, y cada uno elige sus issues. Los repos nuevos de <code>repos.json</code> entran en el primero.
      </p>
      <div className="aj-card">
        <table className="aj-tbl">
          <thead>
            <tr>
              <th>Workspace</th>
              <th className="hide-m">Repos</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {d.workspaces.map((w) => (
              <tr
                key={w.slug}
                data-ajworkspace={w.slug}
                tabIndex={0}
                onClick={() => shell.openSettings('workspaces', w.slug)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') shell.openSettings('workspaces', w.slug);
                }}
              >
                <td>
                  <b>{w.name}</b>
                  <small className="mono">{w.slug}</small>
                </td>
                <td className="hide-m">{w.repos.length ? w.repos.join(', ') : <span className="m">—</span>}</td>
                <td>
                  <State w={w} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Sec title="Nuevo workspace" lead="Empieza vacío: después le movés sus repos y elegís sus integraciones.">
        <Row
          label="Nombre"
          desc="Cómo se lo ve en el tablero."
          ctl={
            <input className="aj-in" aria-label="Nombre del workspace" placeholder="Contoso" value={name} onChange={(event) => setName(event.target.value)} />
          }
        />
        <Row
          label="Slug"
          desc="Para las direcciones y la terminal (--workspace): minúsculas, números y guiones. No se cambia después."
          ctl={
            <input
              className="aj-in mono"
              aria-label="Slug del workspace"
              placeholder="contoso"
              value={finalSlug}
              onChange={(event) => {
                setSlugTouched(true);
                setSlug(event.target.value);
              }}
            />
          }
        />
        <Row
          label=""
          ctl={
            <button className="btn-s primary" data-ajwscreate disabled={!name.trim() || !finalSlug} onClick={create}>
              Crear workspace
            </button>
          }
        />
      </Sec>
    </>
  );
}

export function WorkspacePage({ data, slug }: { data: Data; slug: string }) {
  const { shell, change, put } = useWorkspaces();
  const repoColor = useRepoColor();
  const d = data.workspaces;
  const w = d?.workspaces.find((x) => x.slug === slug);
  const crumbs = (
    <div className="aj-crumbs">
      <SectionLink to="workspaces">Workspaces</SectionLink> › <span>{w?.name ?? slug}</span>
    </div>
  );
  if (!d)
    return (
      <>
        {crumbs}
        <div className="empty">Cargando…</div>
      </>
    );
  if (!w)
    return (
      <>
        {crumbs}
        <p className="bad">No hay un workspace {slug}.</p>
      </>
    );

  const others = d.workspaces.filter((x) => x.slug !== slug);
  const param = { slug };
  const rename = (el: HTMLInputElement) =>
    change(async () => {
      put((await ok(client.api.settings.workspaces[':slug'].$post({ param, json: { name: el.value.trim() } }))) as unknown as WorkspacesData);
      shell.toast('Guardado.');
    });
  const move = (repo: string, to: string, toName: string) =>
    change(async () => {
      const next = (await ok(client.api.settings.workspaces[':slug'].repos.$post({ param: { slug: to }, json: { repo } }))) as unknown as WorkspacesData;
      put(next);
      const active = next.moved?.active ?? 0;
      shell.toast(
        active
          ? `Listo: ${repo} está en ${toName}. Sus ${active} trabajo${active === 1 ? '' : 's'} abierto${active === 1 ? '' : 's'} siguen ahí, con su issue.`
          : `Listo: ${repo} está en ${toName}.`,
      );
    });
  const agent = (connection: string, on: boolean) =>
    change(async () => {
      put((await ok(client.api.settings.workspaces[':slug'].agents.$post({ param, json: { connection, on } }))) as unknown as WorkspacesData);
    });
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Borrar el workspace ${w.name}? No tiene repos; sus integraciones elegidas se pierden.`)) return;
      put((await ok(client.api.settings.workspaces[':slug'].delete.$post({ param }))) as unknown as WorkspacesData);
      shell.toast(`Listo: ${w.name} ya no existe.`);
      shell.openSettings('workspaces');
    });

  const elsewhere = others.flatMap((x) => x.repos.map((repo) => ({ repo, from: x })));
  return (
    <>
      {crumbs}
      <h1>{w.name}</h1>
      <p className="lead">
        <State w={w} /> Sus integraciones (issues, código y agentes) se eligen en{' '}
        <a
          href={`/ajustes/integraciones${slug === 'default' ? '' : `?w=${slug}`}`}
          data-ajwsintegrations
          onClick={(event) => {
            event.preventDefault();
            shell.openSettings('integraciones', null, null, null, slug === 'default' ? null : slug);
          }}
        >
          Integraciones
        </a>
        .
      </p>

      <Sec title="General">
        <Row label="Nombre" ctl={<input className="aj-in" aria-label="Nombre del workspace" defaultValue={w.name} ref={onCommit(rename)} />} />
        <Row
          label="Slug"
          desc={slug === 'default' ? 'Donde entran los repos nuevos de repos.json.' : '--workspace en la terminal.'}
          ctl={<span className="aj-ro">{w.slug}</span>}
        />
      </Sec>

      <Sec title="Repos" lead="Un repo está en un solo workspace. Al moverlo se lleva sus trabajos y pedidos, y su cuenta de Claude si este no la tenía.">
        {w.repos.map((repo) => (
          <Row
            key={repo}
            label={
              <>
                <i className="aj-sq" style={{ background: repoColor(repo) }} />
                {repo}
              </>
            }
            ctl={
              others.length ? (
                <select
                  className="aj-in"
                  aria-label={`Mover ${repo} a`}
                  data-ajwsmove={repo}
                  value=""
                  onChange={(event) => {
                    const to = others.find((x) => x.slug === event.target.value);
                    if (to) void move(repo, to.slug, to.name);
                  }}
                >
                  <option value="">Mover a…</option>
                  {others.map((x) => (
                    <option key={x.slug} value={x.slug}>
                      {x.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="aj-ro">—</span>
              )
            }
          />
        ))}
        {elsewhere.length ? (
          <Row
            label="Sumar un repo"
            desc="De otro workspace."
            ctl={
              <select
                className="aj-in"
                aria-label="Sumar un repo"
                data-ajwsadd
                value=""
                onChange={(event) => {
                  if (event.target.value) void move(event.target.value, slug, w.name);
                }}
              >
                <option value="">Elegir…</option>
                {elsewhere.map(({ repo, from }) => (
                  <option key={repo} value={repo}>
                    {repo} ({from.name})
                  </option>
                ))}
              </select>
            }
          />
        ) : null}
        {!w.repos.length && !elsewhere.length ? <Row label="Sin repos" ctl={<span className="aj-ro">—</span>} /> : null}
      </Sec>

      <Sec title="Agentes" lead="Las cuentas de Claude que corren sus tareas. El token de cada una se pone en Integraciones → Claude.">
        {(d.agents ?? []).map((a) => {
          const mine = w.agents.find((x) => x.id === a.id);
          return (
            <Row
              key={a.id}
              label={a.name}
              desc={mine?.default ? 'La de por defecto del workspace.' : undefined}
              ctl={<Switch on={Boolean(mine)} label={`${a.name} en ${w.name}`} data-ajwsagent={a.id} onToggle={() => agent(a.id, !mine)} />}
            />
          );
        })}
      </Sec>

      {slug === 'default' ? null : (
        <Sec title="Borrar">
          <Row
            label="Borrar el workspace"
            desc={w.repos.length ? 'Primero mové sus repos a otro workspace.' : 'No tiene repos. No se puede deshacer.'}
            ctl={
              <button className="btn-s danger" data-ajwsdelete disabled={Boolean(w.repos.length)} onClick={remove}>
                Borrar
              </button>
            }
          />
        </Sec>
      )}
    </>
  );
}
