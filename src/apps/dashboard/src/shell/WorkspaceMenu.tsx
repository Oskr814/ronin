import { useEffect, useRef, useState } from 'react';
import { changed, logout, openSettings, S, toggleRail } from './state.js';
import { openReport } from './report/flow.js';
import { VersionBadge } from './version/VersionBadge.js';
import { useVersionText, VersionItem } from './version/VersionItem.js';
import { VersionPopover } from './version/VersionPopover.js';
import { useVersionNotice } from './version/notice.js';
import { currentWorkspace, enterWorkspace, initials, workspaceColor, workspaceList, type WorkspaceOption } from './workspace.js';

// Top left of the sidebar (#708): the workspace the dashboard is in, and
// what's the person's: their preferences, the workspace's settings for an
// admin, changing workspace and logging out. ronin's seal stays on the right,
// and after it the button that folds the sidebar to a rail of icons (#1077).
// No keyboard shortcuts: Escape closes it, as any menu.

function Avatar({ w }: { w: Pick<WorkspaceOption, 'slug' | 'name'> }) {
  return (
    <span className="ws-av" style={{ background: workspaceColor(w.slug) }} aria-hidden="true">
      {initials(w.name)}
    </span>
  );
}

export function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('ronin-theme', next);
  } catch {
    /* sin storage */
  }
  changed();
}

export function WorkspaceMenu() {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notice = useVersionNotice(open);
  const says = useVersionText();
  const snap = S.snap;
  const list = workspaceList();
  // Before the first workspace (#662), the installation's name.
  const current = currentWorkspace() ?? { slug: '', name: 'ronin', repos: [] };
  const admin = Boolean(snap?.access?.admin);
  const dark = document.documentElement.dataset.theme !== 'light';

  const stay = () => {
    if (leaving.current) clearTimeout(leaving.current);
    leaving.current = null;
  };
  const close = () => {
    stay();
    setOpen(false);
    setSub(false);
  };
  // A pointer on its way to the submenu may cut across another row: it closes a moment later, not at once.
  const enterSwitch = () => {
    stay();
    setSub(true);
  };
  const leaveSwitch = () => {
    stay();
    leaving.current = setTimeout(() => setSub(false), 250);
  };
  useEffect(() => stay, []);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
    // `close` only uses setters and a ref: the one of any draw does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Drawn on its own when the version is read, also as the session ends.
  if (!snap) return null;

  const act = (fn: () => void) => () => {
    close();
    fn();
  };

  return (
    <div className="brand" ref={box}>
      <button
        className="ws-trigger"
        id="ws-trigger"
        aria-label={says ? `${current.name}: ${says.title}` : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <VersionBadge enters={notice.fresh}>
          <Avatar w={current} />
        </VersionBadge>
        <b>{current.name}</b>
        <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <span className="seal" title="ronin" aria-label="ronin">
        浪人
      </span>
      <button
        type="button"
        className="side-fold"
        title="Plegar la barra lateral ([)"
        aria-label="Plegar la barra lateral"
        aria-keyshortcuts="["
        onClick={toggleRail}
      >
        «
      </button>
      {notice.out ? <VersionPopover box={box} onSeen={notice.seen} /> : null}
      {open ? (
        <div className="wsm" role="menu" aria-label="Workspace y cuenta">
          <div className="who">
            <span className="me-av" aria-hidden="true">
              {initials(snap.me)}
            </span>
            <div>
              <b>{snap.me}</b>
              {admin ? <small>Administrador</small> : null}
            </div>
          </div>
          <VersionItem go={act(() => openSettings('instalacion'))} />
          <hr />
          <button role="menuitem" onClick={act(() => openSettings('perfil'))}>
            <span className="lbl">Preferencias</span>
          </button>
          <button role="menuitem" id="theme" onClick={act(toggleTheme)}>
            <span className="lbl">{dark ? 'Tema claro' : 'Tema oscuro'}</span>
          </button>
          {admin ? (
            <>
              <hr />
              <button role="menuitem" onClick={act(() => openSettings('workspaces', list.length ? current.slug : null))}>
                <span className="lbl">Ajustes del workspace</span>
              </button>
              <button role="menuitem" onClick={act(() => openSettings('usuarios'))}>
                <span className="lbl">Invitar y gestionar personas</span>
              </button>
            </>
          ) : null}
          <hr />
          <button role="menuitem" onClick={act(openReport)}>
            <span className="lbl">Reportar un error</span>
          </button>
          <hr />
          {list.length > 1 ? (
            <div className="ws-switch" onMouseEnter={enterSwitch} onMouseLeave={leaveSwitch}>
              <button role="menuitem" aria-haspopup="menu" aria-expanded={sub} className={sub ? 'on' : ''} onClick={() => setSub(!sub)}>
                <span className="lbl">Cambiar de workspace</span>
                <svg className="arrow" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
              {sub ? (
                <div className="wss" role="menu" aria-label="Workspaces">
                  {list.map((w) => (
                    <button key={w.slug} role="menuitemradio" aria-checked={w.slug === current.slug} onClick={act(() => void enterWorkspace(w.slug))}>
                      <Avatar w={w} />
                      <span className="lbl">
                        <span>{w.name}</span>
                        <span className="repos">{w.repos.length === 1 ? '1 repositorio' : `${w.repos.length} repositorios`}</span>
                      </span>
                      <svg className="check" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M5 12.5 10 17l9-10" />
                      </svg>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <button role="menuitem" id="logout" onClick={act(() => void logout())}>
            <span className="lbl">Cerrar sesión</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
