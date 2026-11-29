import { roleName, since, type Person, type RoninAccount, type Team } from '@apps/dashboard/src/pages/settings/model.js';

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

// Their role in each workspace where they see something; admins, all.
const workspaces = (u: Team['people'][number]) => {
  if (u.role === 'admin') return <span className="m">Todos</span>;
  const shown = u.workspaces.filter((w) => (w.role ?? w.default) !== 'ninguno');
  return shown.length ? (
    <span className="aj-chips">
      {shown.map((w) => (
        <span key={w.slug} className="aj-chip">
          {w.name} · <b>{roleName(w.role ?? w.default)}</b>
          {w.role ? '' : ' (por defecto)'}
        </span>
      ))}
    </span>
  ) : (
    <span className="m">Ninguno</span>
  );
};

// One of the team, in the list: their account of ronin, their role and their workspaces.
export function TeamRow({ u, open }: { u: Team['people'][number]; open: (login: string) => void }) {
  return (
    <tr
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
      <td className="hide-m">{workspaces(u)}</td>
      <td className="hide-m m aj-when">
        {since(u.lastSeenAt)}
        {u.addedBy ? <small>agregado por @{u.addedBy}</small> : null}
      </td>
    </tr>
  );
}
