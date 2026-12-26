import { useState } from 'react';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { logout } from '@apps/dashboard/src/shell/state/routes.js';
import { toggleTheme } from '@apps/dashboard/src/shell/WorkspaceMenu.js';
import type { Me, Row } from '../api.js';
import { isClosed, isWorked, statusOf } from '../model.js';
import type { Place } from '../path.js';
import { Mails } from './Mails.js';

// The sidebar of the role Pedidos (#1467): their requests and Novedades, the
// ones still going, and their account.
export function Side({ me, rows, place, go }: { me: Me; rows: Row[]; place: Place; go: (path: string) => void }) {
  const [mails, setMails] = useState(false);
  const [dark, setDark] = useState(document.documentElement.dataset.theme !== 'light');
  const open = rows.filter((r) => !isClosed(r));

  return (
    <aside className="side" aria-label="Mis pedidos">
      <div className="brand">
        <b className="mr-brand">Pedidos</b>
        <span className="seal" aria-hidden="true">
          浪人
        </span>
      </div>
      <div className="quick">
        <button aria-pressed={place.page === 'list'} onClick={() => go('/pedidos')}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />
          </svg>
          Mis pedidos
          <span className="c">{open.length || ''}</span>
        </button>
        <button aria-pressed={place.page === 'updates'} onClick={() => go('/novedades')}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 5h16v14H4zM8 9h8M8 13h5" />
          </svg>
          Novedades
          <span className="c">{me.updates || ''}</span>
        </button>
      </div>
      <div className="tree">
        {open.length > 0 && (
          <div className="grp">
            <b>En curso</b>
          </div>
        )}
        {open.map((r) => {
          const [cls, label] = statusOf(r);

          return (
            <button key={r.number} className="item" aria-current={place.page === 'request' && place.n === r.number} onClick={() => go(`/pedidos/${r.number}`)}>
              <span className={`dot ${isWorked(r) ? 'live' : cls}`} />
              <span className="t">{r.title}</span>
              <span className="sub">
                <span className="pd-pn">P-{r.number}</span> · {r.appName}
              </span>
              <span className="last">{r.replyToTeam ? 'El equipo te escribió' : label}</span>
            </button>
          );
        })}
      </div>
      <div className="mr-me">
        <div className="who">
          <b>{S.asker?.name || me.name}</b>
          <small>{me.email}</small>
        </div>
        <button type="button" className="link" onClick={() => setMails(true)}>
          Correos
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            toggleTheme();
            setDark(!dark);
          }}
        >
          {dark ? 'Tema claro' : 'Tema oscuro'}
        </button>
        <button type="button" className="link" onClick={() => void logout()}>
          Salir
        </button>
      </div>
      {mails && <Mails me={me} close={() => setMails(false)} />}
    </aside>
  );
}
