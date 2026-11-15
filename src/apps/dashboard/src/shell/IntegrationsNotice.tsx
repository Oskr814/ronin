import { missingText } from '../lib/integrations.js';
import { openSettings, S } from './state.js';

// Above every page while the workspace lacks one of its integrations (#501):
// ronin takes no work until then, and says what's missing. An admin goes
// to Integraciones from here; the rest know whom to ask. Integraciones
// says it itself.
export function IntegrationsNotice() {
  const state = S.snap?.integrations;
  if (!state || state.ready) return null;
  if (S.page === 'ajustes' && S.aj.sec === 'integraciones') return null;
  const admin = Boolean(S.snap?.access.admin);
  return (
    <div className="int-notice" role="status">
      <span>
        <b>ronin no toma trabajo.</b> Falta {missingText(state.missing)}.{admin ? '' : ' Un administrador lo hace en Ajustes → Integraciones.'}
      </span>
      {admin ? (
        <button className="btn-s" onClick={() => openSettings('integraciones')}>
          Ir a Integraciones
        </button>
      ) : null}
    </div>
  );
}
