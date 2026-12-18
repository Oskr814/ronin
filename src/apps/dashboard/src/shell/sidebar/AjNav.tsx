import { Fragment } from 'react';
import { AJ_SECTIONS, goHome, openSettings, repoColor, repoShort, S } from '../state.js';

const OWN = ['perfil', 'notificaciones'];

// Ajustes' sections the person sees, in order. Without workspaces (no
// database), the repos' settings are a section of their own (#611).
export function ajSections(): string[] {
  const snap = S.snap!;
  if (!snap.access.admin) return OWN;

  return [...OWN, 'general', 'workspaces', 'usuarios', ...(snap.integrations ? [] : ['repos']), 'exploracion', 'previews', 'instalacion', 'registro'];
}

// Ajustes' own: Tu cuenta, and Administración for admins.
export function AjNav() {
  const snap = S.snap!;
  const button = (sec: string) => (
    <button
      key={sec}
      data-aj={sec}
      aria-pressed={S.aj.sec === sec && !(sec === 'repos' && S.aj.repo) && !(sec === 'workspaces' && S.aj.workspace)}
      onClick={() => openSettings(sec, null)}
    >
      <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: AJ_SECTIONS[sec].icon }} />
      {AJ_SECTIONS[sec].name}
    </button>
  );
  const admin = ajSections().filter((sec) => !OWN.includes(sec));

  return (
    <div className="quick" id="quick">
      <button data-aj-back onClick={goHome}>
        <svg viewBox="0 0 24 24">
          <path d="m15 18-6-6 6-6" />
        </svg>
        Volver al tablero
      </button>
      <div className="aj-grp">
        Tu cuenta <span>{snap.me}</span>
      </div>
      {OWN.map(button)}
      {admin.length > 0 && <div className="aj-grp">Administración</div>}
      {admin.map((sec) => (
        <Fragment key={sec}>
          {button(sec)}
          {sec === 'workspaces' &&
            (snap.integrations?.list ?? []).map((w) => (
              <button
                key={w.slug}
                className="aj-sub"
                data-aj="workspaces"
                data-ajws={w.slug}
                aria-pressed={S.aj.sec === 'workspaces' && S.aj.workspace === w.slug}
                onClick={() => openSettings('workspaces', w.slug)}
              >
                <i className="aj-ws-dot" />
                {w.name}
              </button>
            ))}
          {sec === 'repos' &&
            snap.repos.map((repo) => (
              <button
                key={repo}
                className="aj-sub"
                data-aj="repos"
                data-ajrepo={repo}
                aria-pressed={S.aj.sec === 'repos' && S.aj.repo === repo}
                onClick={() => openSettings('repos', repo)}
              >
                <i style={{ background: repoColor(repo) }} />
                {repoShort(repo)}
              </button>
            ))}
        </Fragment>
      ))}
    </div>
  );
}
