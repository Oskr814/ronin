import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type ReactNode } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { Row, Sec, Switch, useChange } from './parts.js';
import { GITHUB_PERMISSION, githubLets, repoShort, roleName, ROLES, type Access, type AccessPerson, type Role } from './model.js';
import type { Data } from './Settings.js';

// A workspace's Acceso (#713): who works in it and what they can do. A role
// per person holds for all its repos; opening a person, a repo can have its
// own. Whoever enters without one chosen has the workspace's default, and
// shows here too. GitHub still caps it: what GitHub doesn't give (triage or
// more), nobody sees.

export const accessKey = (slug: string) => ['settings', 'access', slug];

const ROLE_IDS = Object.keys(ROLES) as Role[];
const SHOWN = 2;

// The repos a person sees there, by name: the first ones, and +N with the
// rest in a popover.
function Names({ repos }: { repos: string[] }) {
  if (!repos.length) return <span className="m">Ninguno</span>;
  const rest = repos.slice(SHOWN);
  return (
    <span className="aj-names">
      {repos.slice(0, SHOWN).map((repo) => (
        <span key={repo} className="aj-name">
          {repoShort(repo)}
        </span>
      ))}
      {rest.length ? (
        <span className="aj-more" tabIndex={0} aria-label={`${rest.length} más: ${rest.map(repoShort).join(', ')}`}>
          +{rest.length}
          <span className="aj-more-pop" role="tooltip">
            {rest.map((repo) => (
              <span key={repo}>{repoShort(repo)}</span>
            ))}
          </span>
        </span>
      ) : null}
    </span>
  );
}

const sees = (p: AccessPerson) => (p.admin ? p.repos : p.repos.filter((r) => r.role !== 'ninguno' && githubLets(r.github)));

function Summary({ p }: { p: AccessPerson }) {
  const exceptions = p.repos.filter((r) => Object.keys(r.own).length).length;
  const blocked = p.admin ? 0 : p.repos.filter((r) => !githubLets(r.github)).length;
  const notes = [exceptions ? `${exceptions} ${exceptions === 1 ? 'excepción' : 'excepciones'}` : '', blocked ? `GitHub no le da ${blocked}` : ''].filter(
    Boolean,
  );
  return (
    <>
      <Names repos={sees(p).map((r) => r.repo)} />
      {notes.length ? <small>{notes.join(' · ')}</small> : null}
    </>
  );
}

export function WorkspaceAccess({ data, slug }: { data: Data; slug: string }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const [q, setQ] = useViewState('settings.access.q', '');
  const [open, setOpen] = useState<string[]>([]);
  const d = data.access;
  if (!d) return <div className="empty">Cargando…</div>;

  const param = { slug };
  const put = (next: Access) => {
    queryClient.setQueryData(accessKey(slug), next);
    void queryClient.invalidateQueries({ queryKey: ['settings', 'users'] });
  };
  const send = (run: () => Promise<unknown>) =>
    change(async () => {
      put((await run()) as Access);
      shell.toast('Guardado.');
    });
  const access = client.api.settings.workspaces[':slug'].access;
  const setRole = (login: string, json: { role?: Role | null; desplegar?: boolean }) => send(() => ok(access.$post({ param, json: { login, ...json } })));
  const setRepo = (login: string, repo: string, json: { role?: Role | null; desplegar?: boolean | null }) =>
    send(() => ok(access.repo.$post({ param, json: { login, repo, ...json } })));
  const setDefault = (role: Role) => send(() => ok(access.default.$post({ param, json: { role } })));
  const toggle = (login: string) => setOpen((now) => (now.includes(login) ? now.filter((l) => l !== login) : [...now, login]));

  const query = q.trim().toLowerCase();
  const people = d.people.filter((p) => !query || `${p.login} ${p.name ?? ''} ${p.email ?? ''}`.toLowerCase().includes(query));
  const cols = d.deploys ? 4 : 3;
  const defaultName = roleName(d.default);

  // Under an opened person, a row per repo in the table's own columns: its
  // name and what GitHub gives (Persona), its role (Rol), its deploy
  // (Desplegar) and whether they see it (Repositorios).
  const repoRows = (p: AccessPerson) =>
    p.repos.map((r) => {
      const lets = githubLets(r.github);
      const fromWorkspace = p.role ?? d.default;
      return (
        <tr key={`${p.login}:${r.repo}`} className="aj-acc-repo" data-ajaccrepos={`${p.login}|${r.repo}`}>
          <td>
            <span className="aj-name">{repoShort(r.repo)}</span>
            <small className={lets ? '' : 'warn-t'}>GitHub: {r.github ? (GITHUB_PERMISSION[r.github] ?? r.github) : 'sin acceso'}</small>
          </td>
          <td>
            <select
              className={`aj-in${r.own.role ? ' own' : ''}`}
              aria-label={`Rol de ${p.name || p.login} en ${r.repo}`}
              data-ajaccrepo={`${p.login}|${r.repo}`}
              disabled={!lets}
              value={r.own.role ?? ''}
              onChange={(event) => void setRepo(p.login, r.repo, { role: (event.target.value || null) as Role | null })}
            >
              <option value="">Igual ({roleName(fromWorkspace)})</option>
              {ROLE_IDS.map((id) => (
                <option key={id} value={id}>
                  {roleName(id)}
                </option>
              ))}
            </select>
          </td>
          {d.deploys ? (
            <td>
              <select
                className={`aj-in${r.own.desplegar === undefined ? '' : ' own'}`}
                aria-label={`Desplegar ${r.repo}: ${p.name || p.login}`}
                data-ajaccdeploy={`${p.login}|${r.repo}`}
                disabled={!lets || r.role === 'ninguno'}
                value={r.own.desplegar === undefined ? '' : r.own.desplegar ? 'si' : 'no'}
                onChange={(event) => void setRepo(p.login, r.repo, { desplegar: event.target.value === '' ? null : event.target.value === 'si' })}
              >
                <option value="">Igual ({p.desplegar ? 'sí' : 'no'})</option>
                <option value="si">Sí</option>
                <option value="no">No</option>
              </select>
            </td>
          ) : null}
          <td className="hide-m">
            {!lets ? (
              <span className="warn-t">No lo ve: GitHub no se lo da</span>
            ) : r.role === 'ninguno' ? (
              <span className="m">No lo ve</span>
            ) : (
              <span className="m">Lo ve</span>
            )}
          </td>
        </tr>
      );
    });

  const rows: ReactNode[] = people.map((p) => {
    const name = p.name || p.login;
    if (p.admin)
      return (
        <tr key={p.login} data-ajaccess={p.login}>
          <td>
            <b>{name}</b>
            <small>
              <span className="mono">@{p.login}</span>
            </small>
          </td>
          <td>
            <span className="aj-pill admin">Administrador</span>
            <small>Todo, en todos</small>
          </td>
          {d.deploys ? (
            <td>
              <span className="aj-ro">Sí</span>
            </td>
          ) : null}
          <td className="hide-m">
            <Summary p={p} />
          </td>
        </tr>
      );
    const isOpen = open.includes(p.login);
    return (
      <Fragment key={p.login}>
        <tr data-ajaccess={p.login} className={`aj-acc-person${isOpen ? ' open' : ''}`} onClick={() => toggle(p.login)}>
          <td>
            <button
              type="button"
              className="aj-acc-toggle"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Cerrar' : 'Ver'} los repositorios de ${name}`}
              onClick={(event) => {
                event.stopPropagation();
                toggle(p.login);
              }}
            >
              ›
            </button>
            <b>{name}</b>
            <small>
              <span className="mono">@{p.login}</span>
            </small>
          </td>
          <td onClick={(event) => event.stopPropagation()}>
            <select
              className="aj-in"
              aria-label={`Rol de ${name}`}
              data-ajaccrole={p.login}
              value={p.role ?? ''}
              onChange={(event) => void setRole(p.login, { role: (event.target.value || null) as Role | null })}
            >
              <option value="">{defaultName} · por defecto</option>
              {ROLE_IDS.map((id) => (
                <option key={id} value={id}>
                  {roleName(id)}
                </option>
              ))}
            </select>
          </td>
          {d.deploys ? (
            <td onClick={(event) => event.stopPropagation()}>
              <Switch
                on={p.desplegar}
                label={`${name} despliega en ${d.workspace.name}`}
                data-ajaccdeployall={p.login}
                disabled={(p.role ?? d.default) === 'ninguno'}
                onToggle={() => void setRole(p.login, { desplegar: !p.desplegar })}
              />
            </td>
          ) : null}
          <td className="hide-m">
            <Summary p={p} />
          </td>
        </tr>
        {isOpen ? repoRows(p) : null}
      </Fragment>
    );
  });

  return (
    <>
      <p className="lead">
        Quién trabaja en {d.workspace.name} y qué puede hacer. El rol vale para {d.repos.length === 1 ? 'su repositorio' : `sus ${d.repos.length} repositorios`}
        ; abre a una persona para cambiarlo en uno de ellos. Quien GitHub deja entrar y nadie eligió tiene el rol por defecto; para que alguien no entre, elige{' '}
        <i>Sin acceso</i>. GitHub pone el tope: nadie ve aquí un repositorio que GitHub no le deja al menos <i>triage</i>.
      </p>
      <Sec title="Por defecto">
        <Row
          label="Rol por defecto"
          desc={`El de quien entra a ${d.workspace.name} sin que se lo hayan elegido.`}
          ctl={
            <select
              className="aj-in"
              aria-label="Rol por defecto"
              data-ajaccdefault
              value={d.default}
              onChange={(event) => void setDefault(event.target.value as Role)}
            >
              {ROLE_IDS.map((id) => (
                <option key={id} value={id}>
                  {roleName(id)}
                </option>
              ))}
            </select>
          }
        />
      </Sec>
      <div className="aj-bar">
        <input className="aj-in" placeholder="Buscar por nombre o login" value={q} onChange={(event) => setQ(event.target.value)} aria-label="Buscar" />
        <button className="btn-s primary" data-ajaccadd onClick={() => shell.openSettings('usuarios')}>
          Agregar persona
        </button>
      </div>
      <div className="aj-card">
        <table className="aj-tbl aj-acc">
          <thead>
            <tr>
              <th>Persona</th>
              <th>Rol</th>
              {d.deploys ? <th>Desplegar</th> : null}
              <th className="hide-m">Repositorios</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows
            ) : (
              <tr>
                <td colSpan={cols} className="m">
                  Nadie con esa búsqueda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="aj-foot">
        {ROLE_IDS.filter((id) => id !== 'ninguno').map((id, i) => (
          <span key={id}>
            {i ? ' ' : ''}
            <b>{roleName(id)}</b>: {ROLES[id][1]}.
          </span>
        ))}{' '}
        {d.deploys ? 'Desplegar se da aparte. ' : ''}Los administradores tienen todo en todos los workspaces. Las personas nuevas se agregan en Usuarios.
      </p>
    </>
  );
}
