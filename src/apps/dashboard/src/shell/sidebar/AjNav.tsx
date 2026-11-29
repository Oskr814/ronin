import { AJ_SECTIONS, goHome, openSettings, repoColor, repoShort, S } from '../state.js';

// Ajustes' own: Tu cuenta, and Administración for admins.
export function AjNav() {
  const snap = S.snap!;
  const button = (sec: string) => (
    <button
      data-aj={sec}
      aria-pressed={S.aj.sec === sec && !(sec === 'repos' && S.aj.repo) && !(sec === 'workspaces' && S.aj.workspace)}
      onClick={() => openSettings(sec, null)}
    >
      <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: AJ_SECTIONS[sec].icon }} />
      {AJ_SECTIONS[sec].name}
    </button>
  );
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
      {button('perfil')}
      {button('notificaciones')}
      {snap.access.admin ? (
        <>
          <div className="aj-grp">Administración</div>
          {button('general')}
          {button('workspaces')}
          {(snap.integrations?.list ?? []).map((w) => (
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
          {button('usuarios')}
          {/* Without workspaces (no database), the repos' settings are a section of their own (#611). */}
          {snap.integrations ? null : button('repos')}
          {(snap.integrations ? [] : snap.repos).map((repo) => (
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
          {button('exploracion')}
          {button('previews')}
          {button('instalacion')}
          {button('registro')}
        </>
      ) : null}
    </div>
  );
}
