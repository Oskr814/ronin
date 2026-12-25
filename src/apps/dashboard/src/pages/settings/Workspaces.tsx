import { WorkspaceSkills } from './Skills.js';
import { WorkspaceAutonomy } from './Autonomy.js';
import { WorkspaceModels } from './WorkspaceModels.js';
import { WorkspaceRunners } from './WorkspaceRunners.js';
import { useEffect, useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import { Logo } from '@apps/dashboard/src/lib/logos.js';
import { IntegrationCards, IntegrationPage, Missing, PAGES } from './Integrations.js';
import { onCommit, Row, Sec, SectionLink } from './parts.js';
import type { Page, WorkspaceRow, Workspaces as WorkspacesData } from './model.js';
import type { Data } from './Settings.js';
import { PageTip } from './components/Tour/PageTip.js';
import { stepsOfPage } from './components/Tour/setup.js';
import { TourTip } from './components/Tour/TourTip.js';
import { useWorkspaces } from './WorkspaceRepos.js';
import { WorkspaceAccess } from './WorkspaceAccess.js';

// Ajustes → Workspaces (#501, the plan of 15 Nov): one installation, several
// teams, each with its repos and its integrations by role. A workspace's
// page has it all: its integrations (each with its own page under it), its
// repos, its name. The connections are the installation's: two workspaces
// can share GitHub for their code and have each its own issues. `default`
// is where the import puts new repos; it can be renamed, never deleted.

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
  return <span className={w.worked === false ? 'int-chip' : 'int-chip bad'}>○ Falta {missingText(w.missing)}</span>;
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
        instalación: el mismo GitHub sirve a todos para el código, y cada uno elige sus issues. Los repositorios se suman en la página de cada workspace.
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

      <TourTip step="workspace" title="Crea el workspace" closes>
        Reúne los repositorios de un equipo. El nombre se puede cambiar después.
      </TourTip>
      <Sec title="Nuevo workspace" lead="Empieza vacío: después se le agregan sus repositorios y se eligen sus integraciones.">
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
            <button className="btn-s primary" data-ajwscreate disabled={!name.trim() || !finalSlug} onClick={() => void create()}>
              Crear workspace
            </button>
          }
        />
      </Sec>
    </>
  );
}

// A workspace's tabs (#713): General, its integrations (its repos are its
// code's), its name and Borrar; Acceso, who works in it; Skills; and
// Agente y modelos, what its tasks run with (#1137); Runners, the machines
// that run them (#1340); Autonomía, how much
// review each scope of its apps needs (#739). At
// /ajustes/workspaces/<slug>[/acceso]; an old /general is General.
export const TABS = [
  ['', 'General'],
  ['acceso', 'Acceso'],
  ['modelos', 'Agente y modelos'],
  ['runners', 'Runners'],
  ['skills', 'Skills'],
  ['autonomia', 'Autonomía'],
] as const;
const TAB_IDS: readonly string[] = [...TABS.map(([id]) => id), 'general'];

// A workspace: its tabs; or, with `page`, one of its integrations (github, claude).
export function WorkspacePage({ d, data, slug, page }: { d: Page; data: Data; slug: string; page: string | null }) {
  const { shell, change, put } = useWorkspaces();
  const list = data.workspaces;
  const w = list?.workspaces.find((x) => x.slug === slug);
  // A slug it had before (#662): the page goes to the one it has now.
  const moved = w ? null : list?.workspaces.find((x) => x.aliases?.includes(slug));
  useEffect(() => {
    if (moved) shell.openSettings('workspaces', page ? `${moved.slug}/${page}` : moved.slug);
  }, [moved, page, shell]);
  const name = w?.name ?? slug;
  const tab =
    page === null || TAB_IDS.includes(page)
      ? page === 'acceso' || page === 'modelos' || page === 'runners' || page === 'skills' || page === 'autonomia'
        ? page
        : ''
      : null;
  const integration = page && tab === null ? PAGES[page] : null;
  const crumbs = (
    <div className="aj-crumbs">
      <SectionLink to="workspaces">Workspaces</SectionLink> ›{' '}
      {tab === null ? (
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

  if (tab === null)
    return (
      <>
        {crumbs}
        <PageTip of={stepsOfPage(data.view)} />
        <h1 className="int-title">
          {integration ? <Logo name={integration.logo} title={integration.name} /> : null}
          {integration?.name ?? page}
        </h1>
        <IntegrationPage d={d} data={data} slug={slug} page={page!} />
      </>
    );

  const param = { slug };
  const rename = (el: HTMLInputElement) =>
    change(async () => {
      put((await ok(client.api.settings.workspaces[':slug'].$post({ param, json: { name: el.value.trim() } }))) as unknown as WorkspacesData);
      shell.toast('Guardado.');
    });
  // Another slug (#662): the page goes to the new one, and the old one still leads here.
  const reslug = (el: HTMLInputElement) =>
    change(async () => {
      const next = el.value.trim();
      if (next === w.slug) return;
      const view = (await ok(client.api.settings.workspaces[':slug'].$post({ param, json: { slug: next } }))) as unknown as WorkspacesData & { slug: string };
      put(view);
      shell.toast(`Guardado: el slug ahora es ${view.slug}. Los enlaces con ${w.slug} siguen llevando aquí.`);
      shell.openSettings('workspaces', view.slug);
    });
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Borrar el workspace ${w.name}? No tiene repositorios; sus integraciones elegidas se pierden.`)) return;
      put((await ok(client.api.settings.workspaces[':slug'].delete.$post({ param }))) as unknown as WorkspacesData);
      shell.toast(`Listo: ${w.name} ya no existe.`);
      shell.openSettings('workspaces');
    });

  const x = data.integrations;
  const tabs = (
    <div className="aj-seg aj-tabs" role="tablist" aria-label={`Ajustes de ${w.name}`}>
      {TABS.map(([id, label]) => (
        <button
          key={id || 'general'}
          role="tab"
          data-ajwstab={id || 'general'}
          aria-pressed={tab === id}
          aria-selected={tab === id}
          onClick={() => shell.openSettings('workspaces', id ? `${slug}/${id}` : slug)}
        >
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <>
      {crumbs}
      <PageTip of={[]} />
      <h1>{w.name}</h1>
      {tabs}
      {tab === 'acceso' ? (
        <WorkspaceAccess data={data} slug={slug} />
      ) : tab === 'modelos' ? (
        <WorkspaceModels data={data} slug={slug} />
      ) : tab === 'runners' ? (
        <WorkspaceRunners slug={slug} />
      ) : tab === 'skills' ? (
        <WorkspaceSkills slug={slug} />
      ) : tab === 'autonomia' ? (
        <WorkspaceAutonomy slug={slug} />
      ) : (
        <>
          <p className="lead">
            Con qué se trabaja en sus repositorios, por rol. Código, issues y al menos un agente son obligatorios: hasta tener los tres, no se toma trabajo en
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
          <Sec title="Workspace">
            <Row
              label="Nombre"
              ctl={<input className="aj-in" aria-label="Nombre del workspace" defaultValue={w.name} ref={onCommit((el) => void rename(el))} />}
            />
            <Row
              label="Slug"
              desc="En las direcciones del tablero y en --workspace en la terminal. Minúsculas, números y guiones."
              ctl={<input className="aj-in mono" aria-label="Slug del workspace" defaultValue={w.slug} ref={onCommit((el) => void reslug(el))} />}
            />
          </Sec>
          <Sec title="Borrar">
            <Row
              label="Borrar el workspace"
              desc={w.repos.length ? 'Primero hay que quitar sus repositorios.' : 'No tiene repositorios. No se puede deshacer.'}
              ctl={
                <button className="btn-s" data-ajwsdelete disabled={Boolean(w.repos.length)} onClick={() => void remove()}>
                  Borrar
                </button>
              }
            />
          </Sec>
        </>
      )}
    </>
  );
}
