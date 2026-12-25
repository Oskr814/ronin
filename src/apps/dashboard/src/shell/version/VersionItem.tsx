import { useVersion } from './query.js';

// The new version in the workspace's menu (#1357), in a section of its own.
export function VersionItem({ go }: { go(): void }) {
  const { data, pending, next, many } = useVersion();
  if (!next) return null;

  return (
    <>
      <hr />
      <button role="menuitem" className={many ? 'up-item many' : 'up-item'} onClick={go}>
        <span className="lbl">
          <span>{many ? `${pending.length} actualizaciones pendientes` : 'Actualización disponible'}</span>
          <small>{many ? `Tienes ${data!.installed}` : next}</small>
        </span>
        <svg className="up-down" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4v11M7 10.5l5 5 5-5M4 20h16" />
        </svg>
      </button>
    </>
  );
}
