import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import { Logo } from '@apps/dashboard/src/lib/logos.js';
import { IntegrationCards, IntegrationPage, Missing, PAGES } from './Integrations.js';
import { onCommit, Row, Sec, SectionLink, useChange } from './parts.js';
import type { Page, WorkspaceRow, Workspaces as WorkspacesData } from './model.js';
import type { Data } from './Settings.js';

// Ajustes → Workspaces (#501, the plan of 15 Nov): one installation, several
// teams, each with its repos and its integrations by role. A workspace's
// page has it all: its integrations (each with its own page under it), its
// repos, its name. The connections are the installation's: two workspaces
// can share GitHub for their code and have each its own issues. `default`
// is where the import puts new repos; it can be renamed, never deleted.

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
  if (w.ready === null) return <span className="int-chip">Sin repositorios</span>;
  if (w.ready) return <span className="int-chip ok">● Toma trabajo</span>;
  return <span className="int-chip bad">○ Falta {missingText(w.missing)}</span>;
}

function useWorkspaces() {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  // What the server answers is the list as it is now; the integrations and
  // the notice read it again.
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
      shell.toast(`Listo: ${name.trim()} está creado. Ahora agrégale sus repositorios y elige sus integraciones.`);
      shell.openSettings('workspaces', finalSlug);
    });
  const open = (w: WorkspaceRow) => shell.openSettings('workspaces', w.slug);

  return (
    <>
      <h1>Workspaces</h1>
      <p className="lead">
        Un workspace por equipo, con sus repositorios y sus integraciones: de dónde salen los issues, el código y los agentes. Las credenciales son de la
        instalación: el mismo GitHub sirve a todos para el código, y cada uno elige sus issues. Los repositorios nuevos de <code>repos.json</code> entran en el
        primero.
      </p>
      <div className="ws-list">
        {d.workspaces.map((w) => (
          <a
            key={w.slug}
            className="ws-card"
            href={`/ajustes/workspaces/${w.slug}`}
            data-ajworkspace={w.slug}
            onClick={(event) => {
              event.preventDefault();
              open(w);
            }}
          >
            <span className="ws-card-t">
              <b>
                {w.name} <small className="mono">{w.slug}</small>
              </b>
              {w.repos.length ? <span className="ws-card-repos">{w.repos.join(', ')}</span> : null}
            </span>
            <State w={w} />
            <span className="ws-card-go">Configurar ›</span>
          </a>
        ))}
      </div>

      <Sec title="Nuevo workspace" lead="Empieza vacío: después se le mueven sus repositorios y se eligen sus integraciones.">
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

// A workspace: its integrations, its repos, its name; or, with `page`, one
// of its integrations (github, claude).
export function WorkspacePage({ d, data, slug, page }: { d: Page; data: Data; slug: string; page: string | null }) {
  const { shell, change, put } = useWorkspaces();
  const repoColor = useRepoColor();
  const list = data.workspaces;
  const w = list?.workspaces.find((x) => x.slug === slug);
  const name = w?.name ?? slug;
  const integration = page ? PAGES[page] : null;
  const crumbs = (
    <div className="aj-crumbs">
      <SectionLink to="workspaces">Workspaces</SectionLink> ›{' '}
      {page ? (
        <>
          <a
            href={`/ajustes/workspaces/${slug}`}
            data-ajwsback
            onClick={(event) => {
              event.preventDefault();
              shell.openSettings('workspaces', slug);
            }}
          >
            {name}
          </a>{' '}
          › <span>{integration?.name ?? page}</span>
        </>
      ) : (
        <span>{name}</span>
      )}
    </div>
  );
  if (!list)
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

  if (page)
    return (
      <>
        {crumbs}
        <h1 className="int-title">
          {integration ? <Logo name={integration.logo} title={integration.name} /> : null}
          {integration?.name ?? page}
        </h1>
        <IntegrationPage d={d} data={data} slug={slug} page={page} />
      </>
    );

  const others = list.workspaces.filter((x) => x.slug !== slug);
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
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Borrar el workspace ${w.name}? No tiene repositorios; sus integraciones elegidas se pierden.`)) return;
      put((await ok(client.api.settings.workspaces[':slug'].delete.$post({ param }))) as unknown as WorkspacesData);
      shell.toast(`Listo: ${w.name} ya no existe.`);
      shell.openSettings('workspaces');
    });

  const elsewhere = others.flatMap((x) => x.repos.map((repo) => ({ repo, from: x })));
  const x = data.integrations;
  return (
    <>
      {crumbs}
      <h1>{w.name}</h1>
      <p className="lead">
        Con qué trabaja ronin en sus repositorios, por rol. Issues, código y al menos un agente son obligatorios: hasta tener los tres, no toma trabajo en
        ellos. Cada integración se configura en su página.
      </p>
      {x ? (
        x.db ? (
          <>
            <Missing x={x} />
            <IntegrationCards x={x} data={data} slug={slug} />
          </>
        ) : null
      ) : (
        <div className="empty">Leyendo las integraciones…</div>
      )}

      <Sec
        title="Repositorios"
        lead="Un repositorio está en un solo workspace. Al moverlo se lleva sus trabajos y pedidos, y su cuenta de Claude si este no la tenía. Su configuración se abre desde su nombre."
      >
        {w.repos.map((repo) => (
          <Row
            key={repo}
            label={
              <a
                href={`/ajustes/workspaces/${slug}/${repo}`}
                data-ajwsrepo={repo}
                onClick={(event) => {
                  event.preventDefault();
                  shell.openSettings('workspaces', `${slug}/${repo}`);
                }}
              >
                <i className="aj-sq" style={{ background: repoColor(repo) }} />
                {repo}
              </a>
            }
            ctl={
              others.length ? (
                <select
                  className="aj-in"
                  aria-label={`Mover ${repo} a`}
                  data-ajwsmove={repo}
                  value=""
                  onChange={(event) => {
                    const to = others.find((o) => o.slug === event.target.value);
                    if (to) void move(repo, to.slug, to.name);
                  }}
                >
                  <option value="">Mover a…</option>
                  {others.map((o) => (
                    <option key={o.slug} value={o.slug}>
                      {o.name}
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
            label="Agregar un repositorio"
            desc="De otro workspace."
            ctl={
              <select
                className="aj-in"
                aria-label="Agregar un repositorio"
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
        {!w.repos.length && !elsewhere.length ? <Row label="Sin repositorios" ctl={<span className="aj-ro">—</span>} /> : null}
      </Sec>

      <Sec title="General">
        <Row label="Nombre" ctl={<input className="aj-in" aria-label="Nombre del workspace" defaultValue={w.name} ref={onCommit(rename)} />} />
        <Row
          label="Slug"
          desc={slug === 'default' ? 'Donde entran los repositorios nuevos de repos.json.' : '--workspace en la terminal.'}
          ctl={<span className="aj-ro">{w.slug}</span>}
        />
      </Sec>

      {slug === 'default' ? null : (
        <Sec title="Borrar">
          <Row
            label="Borrar el workspace"
            desc={w.repos.length ? 'Primero hay que mover sus repositorios a otro workspace.' : 'No tiene repositorios. No se puede deshacer.'}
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
