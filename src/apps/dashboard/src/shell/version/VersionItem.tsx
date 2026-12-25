import { DOING } from './steps.js';
import { useVersion } from './query.js';

// The new version in the workspace's menu (#1357), in a section of its own:
// the one to install, the one going in or the one that failed.
export function useVersionText(): { title: string; detail: string } | null {
  const { data, pending, next, update, kind, many } = useVersion();
  if (kind === 'going') return { title: 'Actualizando', detail: `${DOING[update!.step]()}…` };
  if (kind === 'failed') return { title: 'No se pudo actualizar', detail: `Sigue en ${data!.installed}` };
  if (kind !== 'new') return null;

  return many
    ? { title: `${pending.length} actualizaciones pendientes`, detail: `Tienes ${data!.installed}` }
    : { title: 'Actualización disponible', detail: next! };
}

export function VersionItem({ go }: { go(): void }) {
  const { kind, many } = useVersion();
  const says = useVersionText();
  if (!says) return null;

  return (
    <>
      <hr />
      <button role="menuitem" className={`up-item ${kind}${many ? ' many' : ''}`} onClick={go}>
        <span className="lbl">
          <span>{says.title}</span>
          <small>{says.detail}</small>
        </span>
        {kind === 'new' ? (
          <svg className="up-down" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 4v11M7 10.5l5 5 5-5M4 20h16" />
          </svg>
        ) : (
          <i className={kind === 'going' ? 'up-spin' : 'up-mark'} aria-hidden="true" />
        )}
      </button>
    </>
  );
}
