import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { AddPerson } from './AddPerson.js';
import { AccountRow } from './components/User/AccountRow.js';
import { WorkspaceRow } from './components/User/WorkspaceRow.js';
import { PortalRow } from './components/Users/PortalRow.js';
import { TeamRow } from './components/Users/TeamRow.js';
import { onCommit, Row, Sec, SectionLink, useChange } from './parts.js';
import { events, since, type User as UserData } from './model.js';
import type { Data } from './Settings.js';

// Ajustes → Usuarios (#174, stage 2): the team, their account of ronin
// (#617) and their role; and the portal's accounts (stage 3), with the role
// Usuario. What each member does in a workspace is in its Acceso (#713):
// here, their role in each one.

export function Users({ data }: { data: Data }) {
  const shell = useShell();
  const session = useSession();
  const queryClient = useQueryClient();
  const change = useChange();
  const { portalAdmin } = session;
  const [q, setQ] = useViewState('settings.q', '');
  const [adding, setAdding] = useState(false);
  const d = data.team;
  if (!d)
    return (
      <>
        <h1>Usuarios</h1>
        <div className="empty">Cargando…</div>
      </>
    );
  const portalData = data.portal;
  const query = q.trim().toLowerCase();
  const people = d.people.filter((u) => !query || `${u.login} ${u.name ?? ''} ${u.email ?? ''}`.toLowerCase().includes(query));
  // The team's accounts are in Equipo (#617): here, only who asks in the portal.
  const askers = (portalData?.users ?? []).filter((u) => !u.login);
  const portal = portalAdmin ? askers.filter((u) => !query || `${u.name} ${u.email}`.toLowerCase().includes(query)) : [];
  const f = portalAdmin ? data.filter : 'equipo';
  const open = (login: string) => shell.openSettings('usuarios', login);
  const openAccount = (id: string) => shell.openSettings('usuarios', null, null, id);
  const teamRows = people.map((u) => <TeamRow key={`t${u.login}`} u={u} open={open} />);
  const portalRows = portal.map((u) => <PortalRow key={`p${u.id}`} u={u} apps={portalData?.apps} openAccount={openAccount} />);
  const rows = f === 'equipo' ? teamRows : f === 'portal' ? portalRows : [...teamRows, ...portalRows];
  const counts: Record<string, number> = {
    todos: d.people.length + askers.length,
    equipo: d.people.length,
    portal: askers.length,
  };
  const filter = portalAdmin ? (
    <div className="aj-seg">
      {[
        ['todos', 'Todos'],
        ['equipo', 'Equipo'],
        ['portal', 'Portal'],
      ].map(([k, n]) => (
        <button key={k} data-ajf={k} aria-pressed={f === k} onClick={() => data.chooseFilter(k)}>
          {n} <span className="c">{counts[k]}</span>
        </button>
      ))}
    </div>
  ) : null;
  return (
    <>
      <h1>Usuarios</h1>
      <p className="lead">
        Todos los que usan ronin, cada uno con su cuenta: correo y contraseña. <b>Administradores</b> y <b>miembros</b> son el equipo y entran al tablero. Lo
        que cada miembro ve y hace se da en el <i>Acceso</i> de cada workspace, nunca más de lo que le da GitHub.
        {portalAdmin ? (
          <>
            {' '}
            <b>Usuarios</b> son quienes piden ajustes en el portal, con correo y contraseña: solo ven las aplicaciones que se les habilitan.
          </>
        ) : null}
      </p>
      <div className="aj-bar">
        {filter}
        <input
          className="aj-in"
          data-ajq
          placeholder="Buscar por nombre, login o correo"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          aria-label="Buscar"
        />
        <button className="btn-s primary" data-ajadd onClick={() => setAdding(true)}>
          Agregar persona
        </button>
      </div>
      <div className="aj-card">
        <table className="aj-tbl aj-users">
          <thead>
            <tr>
              <th>Persona</th>
              <th>Rol</th>
              <th className="hide-m">{f === 'portal' ? 'Aplicaciones' : f === 'equipo' ? 'Workspaces' : 'Workspaces o aplicaciones'}</th>
              <th className="hide-m">Entró</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows
            ) : (
              <tr>
                <td colSpan={4} className="m">
                  Nadie con esa búsqueda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="aj-foot">
        Del equipo aparece quien entró alguna vez o agregó un administrador.
        {portalAdmin ? ' Las cuentas del portal existen solo si alguien las invita.' : ''}
      </p>
      {adding && <AddPerson portal={portalData} portalFirst={portalAdmin && f === 'portal'} onClose={() => setAdding(false)} />}
    </>
  );
}

// One of the team: their role, their name and email, and their role in
// each workspace (#713).
export function User({ data, login }: { data: Data; login: string }) {
  const shell = useShell();
  const repoColor = useRepoColor();
  const wordsOf = useWords();
  const session = useSession();
  const queryClient = useQueryClient();
  const change = useChange();
  const crumbs = (
    <div className="aj-crumbs">
      <SectionLink to="usuarios">Usuarios</SectionLink> › <span>{login}</span>
    </div>
  );
  const u = data.user;
  if (!u)
    return (
      <>
        {crumbs}
        <div className="empty">Cargando…</div>
      </>
    );
  const admin = u.role === 'admin';
  const me = u.login === session.me;
  const save = (patch: Record<string, unknown>) =>
    change(async () => {
      const next = (await ok(client.api.settings.users[':login'].$post({ param: { login }, json: patch }))) as unknown as UserData;
      queryClient.setQueryData(['settings', 'user', login], next);
      shell.toast('Guardado.');
    });
  const role = (r: 'admin' | 'member') => {
    if (u.role === r) return;
    if (
      r === 'admin' &&
      !confirm(`¿Hacer administrador a ${u.name || login}? Va a ver todos los repositorios, aunque GitHub no se los dé, y a poder cambiar todos los ajustes.`)
    )
      return;
    save({ role: r });
  };
  const remove = async () => {
    if (!confirm(`¿Quitar a ${u.name || login} de la lista?`)) return;
    try {
      await ok(client.api.settings.users[':login'].remove.$post({ param: { login } }));
      shell.toast(`Quitaste a @${login} de la lista.`);
      shell.openSettings('usuarios');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      shell.toast(`No se pudo. ${(error as Error).message}`);
    }
  };
  const roleSeg = (
    <div className="aj-seg">
      <button data-ajrole="admin" aria-pressed={admin} disabled={u.envAdmin} onClick={() => role('admin')}>
        Administrador
      </button>
      <button data-ajrole="member" aria-pressed={!admin} disabled={u.envAdmin || me} onClick={() => role('member')}>
        Miembro
      </button>
    </div>
  );
  return (
    <>
      {crumbs}
      <h1>{u.name || u.login}</h1>
      <p className="lead">
        <span className="mono">@{u.login}</span> · entró {since(u.lastSeenAt)}
        {u.addedBy ? ` · agregado por @${u.addedBy}` : ''}
      </p>
      <Sec title="Cuenta">
        <AccountRow login={login} account={u.account} me={me} />
        <Row
          label="Rol"
          desc={admin ? 'Ve todos los repositorios, hace todo y administra los ajustes.' : 'Ve sus repositorios, con los permisos de cada uno.'}
          ctl={roleSeg}
          src={
            u.envAdmin ? (
              <>
                <span className="aj-env">.env</span>
                <code>DASHBOARD_ADMINS</code>
                <span>· administrador de respaldo: no se le quita desde aquí, para que nadie quede afuera por un error.</span>
              </>
            ) : me && admin ? (
              <span>No puedes quitarte el rol a ti mismo.</span>
            ) : null
          }
        />
        <Row
          label="Nombre"
          desc="Lo pone la persona en su perfil; un administrador puede corregirlo."
          ctl={
            <input
              className="aj-in"
              maxLength={120}
              data-ajufield="name"
              defaultValue={u.name ?? ''}
              placeholder={u.login}
              aria-label="Nombre"
              ref={onCommit((el) => save({ name: el.value }))}
            />
          }
        />
        <Row
          label="Correo"
          desc={
            me
              ? 'El tuyo lo cambia otro administrador.'
              : 'Con el que entra y al que le llegan los correos de ronin: si tiene cuenta, cambia también con qué correo entra.'
          }
          ctl={
            me ? (
              <span className="aj-ro">{u.email ?? '—'}</span>
            ) : (
              <input
                className="aj-in"
                type="email"
                maxLength={254}
                data-ajufield="email"
                defaultValue={u.email ?? ''}
                placeholder="persona@gmail.com"
                aria-label="Correo"
                ref={onCommit((el) => save({ email: el.value }))}
              />
            )
          }
        />
      </Sec>
      <Sec
        title="Workspaces"
        lead={admin ? 'Todo, en todos, como administrador.' : 'Su rol en cada uno. Lo de cada repositorio se cambia en el Acceso del workspace.'}
      >
        {u.workspaces.map((w) => (
          <WorkspaceRow key={w.slug} w={w} admin={admin} login={login} name={u.name || login} />
        ))}
      </Sec>
      <Sec
        title="Notificaciones"
        lead={
          u.email ? 'Las elige la persona en su perfil; aquí solo se ven.' : <span className="warn-t">Sin correo: no le llega nada hasta que tenga uno.</span>
        }
      >
        {u.notificaciones.map((n) => {
          const evs = events(wordsOf(n.repo));
          return (
            <Row
              key={n.repo}
              label={
                <>
                  <i className="aj-sq" style={{ background: repoColor(n.repo) }} />
                  {n.repo}
                </>
              }
              desc={
                n.events.length
                  ? evs
                      .filter(([id]) => n.events.includes(id))
                      .map(([, name]) => name)
                      .join(' · ')
                  : 'Ninguna'
              }
              ctl={
                <span className="m">
                  {n.events.length} de {evs.length}
                  {n.chosen ? '' : ', las de antes'}
                </span>
              }
            />
          );
        })}
      </Sec>
      {u.envAdmin || me ? null : (
        <section className="aj-sec">
          <button className="btn-s danger" data-ajremove onClick={remove}>
            Quitar de la lista
          </button>
          <p className="aj-foot">Deja de poder entrar al tablero. Su cuenta sigue, para el portal si la usa.</p>
        </section>
      )}
    </>
  );
}
