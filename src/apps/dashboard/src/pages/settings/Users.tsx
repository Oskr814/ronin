import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { short } from '@ui/time.js';
import { AddPerson } from './AddPerson.js';
import { onCommit, Row, Sec, SectionLink, Switch, useChange } from './parts.js';
import {
  appLabel,
  events,
  PERMS,
  portalStatus,
  repoShort,
  setName,
  SETS,
  type Person,
  type RoninAccount,
  type SetName,
  type Team,
  type User as UserData,
} from './model.js';
import type { Data } from './Settings.js';

// Ajustes → Usuarios (#174, stage 2): the team, their account of ronin
// (#617), their role and what each can do repo by repo; and the portal's
// accounts (stage 3), with the role Usuario.

export const since = (iso: string | undefined) => (iso ? `hace ${short(Date.now() - Date.parse(iso))}` : 'nunca');

// How their account of ronin is, in a few words.
const accountState = (a: RoninAccount | null): [string, string] =>
  !a ? ['warn-t', 'sin cuenta'] : a.disabled ? ['warn-t', 'cuenta desactivada'] : a.hasPassword ? ['', a.email] : ['m', `invitado, ${a.email}`];
const AdminPill = ({ u }: { u: Person }) =>
  u.role === 'admin' ? (
    <>
      <span className="aj-pill admin">Administrador</span>
      {u.envAdmin ? (
        <>
          {' '}
          <span className="aj-env" title="DASHBOARD_ADMINS">
            .env
          </span>
        </>
      ) : null}
    </>
  ) : (
    <span className="aj-pill">Miembro</span>
  );

export function Users({ data }: { data: Data }) {
  const shell = useShell();
  const repoColor = useRepoColor();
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
  const repos = (u: Team['people'][number]) =>
    u.role === 'admin' ? (
      <span className="m">Todos</span>
    ) : (
      (() => {
        const shown = u.repos.filter((r) => r.github);
        return shown.length ? (
          shown.map((r) => {
            const label = r.hidden ? 'oculto' : setName(r.set, d.porDefecto) + (r.set ? '' : '*') + (r.desplegar ? ' + desplegar' : '');
            return (
              <span key={r.repo} className={`aj-rp${r.hidden ? ' off' : ''}`}>
                <i style={{ background: repoColor(r.repo) }} />
                {repoShort(r.repo)} <span className="m">{label}</span>
              </span>
            );
          })
        ) : (
          <span className="m">Ninguno en GitHub</span>
        );
      })()
    );
  const portal = portalAdmin ? (portalData?.users ?? []).filter((u) => !query || `${u.name} ${u.email}`.toLowerCase().includes(query)) : [];
  const f = portalAdmin ? data.filter : 'equipo';
  const open = (login: string) => shell.openSettings('usuarios', login);
  const openAccount = (id: string) => shell.openSettings('usuarios', null, null, id);
  const teamRows = people.map((u) => (
    <tr
      key={`t${u.login}`}
      data-ajuser={u.login}
      tabIndex={0}
      onClick={() => open(u.login)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') open(u.login);
      }}
    >
      <td>
        <b>{u.name || u.login}</b>
        <small>
          <span className="mono">@{u.login}</span>
          {u.email ? null : (
            <>
              {' '}
              · <span className="warn-t">sin correo</span>
            </>
          )}
        </small>
      </td>
      <td>
        <AdminPill u={u} />
        <small className={accountState(u.account)[0]}>{accountState(u.account)[1]}</small>
      </td>
      <td className="hide-m">{repos(u)}</td>
      <td className="hide-m m">
        {since(u.lastSeenAt)}
        {u.addedBy ? <small>agregado por @{u.addedBy}</small> : null}
      </td>
    </tr>
  ));
  const portalRows = portal.map((u) => {
    const [cls, label] = portalStatus(u);
    return (
      <tr
        key={`p${u.id}`}
        data-ajcuenta={u.id}
        tabIndex={0}
        className={u.disabled ? 'off' : ''}
        onClick={() => openAccount(u.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') openAccount(u.id);
        }}
      >
        <td>
          <b>{u.name}</b>
          <small>{u.email}</small>
        </td>
        <td>
          <span className="aj-pill user">Usuario</span>
          <small>
            Portal
            {cls === 'ok' ? (
              ''
            ) : (
              <>
                {' '}
                · <span className={cls === 'warn' ? 'warn-t' : 'm'}>{label}</span>
              </>
            )}
          </small>
        </td>
        <td className="hide-m">
          {u.grants.length ? (
            u.grants.map((g) => (
              <span key={`${g.repo}:${g.app}`} className="aj-rp">
                <i style={{ background: repoColor(g.repo) }} />
                {appLabel(portalData?.apps, g)}
              </span>
            ))
          ) : (
            <span className="m">ninguna aplicación</span>
          )}
          {u.today && !u.disabled ? (
            <small>
              quedan {Math.max(0, u.today.limit - u.today.used)} de {u.today.limit} pedidos hoy
            </small>
          ) : null}
        </td>
        <td className="hide-m m">
          {u.lastLoginAt ? since(u.lastLoginAt) : 'nunca'}
          <small>invitada por @{u.createdBy}</small>
        </td>
      </tr>
    );
  });
  const rows = f === 'equipo' ? teamRows : f === 'portal' ? portalRows : [...teamRows, ...portalRows];
  const counts: Record<string, number> = {
    todos: d.people.length + (portalData?.users.length ?? 0),
    equipo: d.people.length,
    portal: portalData?.users.length ?? 0,
  };
  const filter = portalAdmin ? (
    <div className="aj-seg">
      {[
        ['todos', 'Todos'],
        ['equipo', 'Equipo'],
        ['portal', 'Portal'],
      ].map(([k, n]) => (
        <button key={k} data-ajf={k} aria-pressed={f === k} onClick={() => data.chooseFilter(k)}>
          {n} <span className="m">{counts[k]}</span>
        </button>
      ))}
    </div>
  ) : null;
  const team = (patch: { entrada?: string; porDefecto?: string }) =>
    change(async () => {
      const out = (await ok(client.api.settings.team.$post({ json: patch }))) as Partial<Team>;
      queryClient.setQueryData<Team>(['settings', 'users'], (x) => x && { ...x, ...out, entradaSet: true });
      shell.toast('Guardado.');
    });
  return (
    <>
      <h1>Usuarios</h1>
      <p className="lead">
        Todos los que usan ronin, cada uno con su cuenta: correo y contraseña. <b>Administradores</b> y <b>miembros</b> son el equipo y entran al tablero. Quien
        conectó su cuenta de GitHub ve los repositorios que GitHub le da (permiso <i>triage</i> o más), y aquí se le pueden quitar o limitar; quien no la
        conectó ve los que se le dan aquí.
        {portalAdmin ? (
          <>
            {' '}
            <b>Usuarios</b> son quienes piden ajustes en el portal, con correo y contraseña: solo ven las aplicaciones que se les habilitan.
          </>
        ) : null}
      </p>
      {f === 'portal' ? null : (
        <Sec title="Miembros">
          <Row
            label="Permisos por defecto"
            desc="Los de un miembro en cada repositorio, si no se le eligieron otros. Desplegar se da aparte, repositorio por repositorio."
            ctl={
              <select
                className="aj-in"
                data-ajdef
                aria-label="Permisos por defecto"
                defaultValue={d.porDefecto}
                ref={onCommit((el) => team({ porDefecto: el.value }))}
              >
                {Object.entries(SETS).map(([id, [name, desc]]) => (
                  <option key={id} value={id}>
                    {name} ({desc})
                  </option>
                ))}
              </select>
            }
          />
        </Sec>
      )}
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
        <table className="aj-tbl">
          <thead>
            <tr>
              <th>Persona</th>
              <th>Rol</th>
              <th className="hide-m">{f === 'portal' ? 'Aplicaciones' : 'Repositorios'}</th>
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
        Del equipo aparece quien entró alguna vez o agregó un administrador; * = los permisos por defecto.
        {portalAdmin ? ' Las cuentas del portal existen solo si alguien las invita.' : ''}
      </p>
      {adding && <AddPerson portal={portalData} portalFirst={portalAdmin && f === 'portal'} onClose={() => setAdding(false)} />}
    </>
  );
}

// Their account of ronin (#617): the email they enter with, and its link
// to set the password; or, without one, the email to give it with (the
// portal's account with that email, if there's one).
function AccountRow({ login, account, me }: { login: string; account: RoninAccount | null; me: boolean }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<{ account: RoninAccount | null; sent?: boolean; url?: string }>, done: (r: { sent?: boolean }) => string) => {
    setBusy(true);
    try {
      const out = await what();
      queryClient.setQueryData<UserData>(['settings', 'user', login], (x) => x && { ...x, account: out.account });
      void queryClient.invalidateQueries({ queryKey: ['settings', 'users'] });
      setLink(out.url ?? null);
      shell.toast(done(out));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      shell.toast(`No se pudo. ${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const users = client.api.settings.users[':login'];
  const give = () =>
    run(
      async () => (await ok(users.account.$post({ param: { login }, json: { email } }))) as never,
      (r) => (r.sent ? `Le llegó a ${email} el enlace para crear su contraseña.` : 'Cuenta dada. El correo no salió: pásale el enlace.'),
    );
  const resend = () =>
    run(
      async () => (await ok(users.account.link.$post({ param: { login } }))) as never,
      (r) => (r.sent ? 'Le mandamos un enlace nuevo.' : 'El correo no salió: pásale el enlace.'),
    );
  const take = () => {
    if (!confirm(`¿Quitarle a @${login} su cuenta? Deja de poder entrar al tablero; la cuenta sigue para el portal.`)) return;
    void run(
      async () => (await ok(users.account.remove.$post({ param: { login } }))) as never,
      () => 'Ya no entra al tablero.',
    );
  };
  const linkNote = link ? (
    <span>
      El enlace (vale 24 horas, una sola vez): <code className="aj-link">{link}</code>
    </span>
  ) : null;
  if (!account)
    return (
      <Row
        label="Cuenta de ronin"
        desc="Con la que entra al tablero. Si el portal ya tiene una cuenta con ese correo, es esa: desde ahora es la misma."
        ctl={
          <div className="aj-inline">
            <input
              className="aj-in"
              type="email"
              maxLength={254}
              data-ajaccount
              value={email}
              placeholder="persona@gmail.com"
              aria-label="Correo de su cuenta"
              onChange={(event) => setEmail(event.target.value)}
            />
            <button className="btn-s primary" disabled={busy || !email.trim()} onClick={give}>
              Dar cuenta
            </button>
          </div>
        }
        src={linkNote ?? <span className="warn-t">Sin cuenta: no puede entrar al tablero.</span>}
      />
    );
  return (
    <Row
      label="Cuenta de ronin"
      desc={
        account.disabled
          ? 'La cuenta está desactivada (desde el portal): no entra.'
          : account.hasPassword
            ? 'Entra con este correo y su contraseña. Si la olvidó, se la cambia desde «¿Olvidaste tu contraseña?» o con un enlace de aquí.'
            : 'Todavía no creó su contraseña: tiene un enlace para hacerlo.'
      }
      ctl={
        <div className="aj-inline">
          <span className="mono">{account.email}</span>
          <button className="btn-s" disabled={busy || account.disabled} onClick={resend}>
            {account.hasPassword ? 'Enlace para cambiarla' : 'Invitar de nuevo'}
          </button>
          {me ? null : (
            <button className="btn-s danger" disabled={busy} onClick={take}>
              Quitar
            </button>
          )}
        </div>
      }
      src={linkNote}
    />
  );
}

// One of the team: their role, their name and email, and what they can do
// in each repo.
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
  const repoCard = (r: UserData['repos'][number]) => {
    const name = (
      <b>
        <i style={{ background: repoColor(r.repo) }} />
        {r.repo}
      </b>
    );
    const noGithub = r.githubLets === false || r.github === null;
    const custom = r.set === 'custom';
    return (
      <div key={r.repo} className={`aj-card aj-repo${r.hidden ? ' off' : ''}`}>
        <div className="aj-row">
          <div className="l">
            {name}
            <small>
              {noGithub ? 'GitHub no le da acceso: lo ve si se lo das aquí, mientras no conecte su cuenta de GitHub' : `GitHub: ${r.github}`}
              {r.hidden ? (
                <>
                  {' '}
                  · <span className="warn-t">oculto en el tablero</span>
                </>
              ) : null}
            </small>
          </div>
          <div className="ctl">
            <select
              className="aj-in"
              data-ajset={r.repo}
              disabled={r.hidden}
              aria-label={`Permisos en ${r.repo}`}
              defaultValue={r.set ?? ''}
              ref={onCommit((el) => {
                if (el.value !== 'custom') save({ repo: { repo: r.repo, set: el.value || null } });
              })}
            >
              <option value="">Por defecto ({SETS[u.porDefecto as SetName]?.[0] ?? 'Todo'})</option>
              {Object.entries(SETS).map(([id, [n]]) => (
                <option key={id} value={id}>
                  {n}
                </option>
              ))}
              {custom ? <option value="custom">Personalizado</option> : null}
            </select>
            <Switch
              on={!r.hidden}
              data-ajhide={r.repo}
              title={r.hidden ? 'Mostrarle este repositorio' : 'Ocultarle este repositorio'}
              label={`Ve ${r.repo} en el tablero`}
              onToggle={() => save({ repo: { repo: r.repo, hidden: !r.hidden } })}
            />
          </div>
        </div>
        {r.hidden ? null : (
          <div className="aj-perm">
            {PERMS.map(([id, n, hint]) => (
              <label key={id} title={hint}>
                <input
                  type="checkbox"
                  data-ajperm={r.repo}
                  data-p={id}
                  defaultChecked={r.perms[id]}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    if (id === 'desplegar') return save({ repo: { repo: r.repo, desplegar: checked } });
                    save({ repo: { repo: r.repo, custom: { notas: r.perms.notas, aprobar: r.perms.aprobar, acciones: r.perms.acciones, [id]: checked } } });
                  }}
                />
                <span>
                  {n}
                  <small>{hint}</small>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
    );
  };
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
      {admin ? (
        <Sec title="Repositorios">
          {u.repos.map((r) => (
            <Row
              key={r.repo}
              label={
                <>
                  <i className="aj-sq" style={{ background: repoColor(r.repo) }} />
                  {r.repo}
                </>
              }
              desc="Todo, como administrador."
              ctl={<span className="aj-pill">GitHub: {r.github ?? '—'}</span>}
            />
          ))}
        </Sec>
      ) : (
        <section className="aj-sec">
          <h2>Repositorios y permisos</h2>
          <p className="aj-d">
            Un conjunto marca los permisos; tocar uno lo deja como <i>Personalizado</i>. Desplegar se da aparte.
          </p>
          {u.repos.map(repoCard)}
        </section>
      )}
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
