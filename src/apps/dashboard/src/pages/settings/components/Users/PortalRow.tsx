import { useRepoColor } from '@apps/dashboard/src/shell/hooks.js';
import { appLabel, portalStatus, since, type Portal, type PortalUser } from '@apps/dashboard/src/pages/settings/model.js';

// Who asks in the portal, in the list: their applications and what's left of today's requests.
export function PortalRow({ u, apps, openAccount }: { u: PortalUser; apps: Portal['apps'] | undefined; openAccount: (id: string) => void }) {
  const repoColor = useRepoColor();
  const [cls, label] = portalStatus(u);
  return (
    <tr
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
        <span className="aj-pill user">{u.asksInDashboard ? 'Pedidos' : 'Usuario'}</span>
        <small>
          {u.asksInDashboard ? 'Tablero y portal' : 'Portal'}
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
              {appLabel(apps, g)}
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
      <td className="hide-m m aj-when">
        {u.lastLoginAt ? since(u.lastLoginAt) : 'nunca'}
        <small>invitada por @{u.createdBy}</small>
      </td>
    </tr>
  );
}
