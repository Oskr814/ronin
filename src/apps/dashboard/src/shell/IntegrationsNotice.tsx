import { missingText } from '../lib/integrations.js';
import { openSettings, S } from './state.js';

// Above every page while a workspace lacks one of its integrations (#501):
// ronin takes no work in it until then, and says what's missing. With more
// than one workspace, it says which (only of the repos the person sees). An
// admin goes to that workspace's page from here, to the
// integration's own page when only one is missing; the rest know whom to
// ask. The workspace's page says it itself.

// The integration's page when only that is missing.
const pageOf = (missing: readonly string[]) =>
  (missing.length === 1 ? ({ agent: 'claude', code: 'github', levels: 'modelos' } as Record<string, string>)[missing[0]] : undefined) ?? null;

export function IntegrationsNotice() {
  const state = S.snap?.integrations;
  if (!state || state.ready) return null;
  if (S.page === 'ajustes' && S.aj.sec === 'workspaces' && S.aj.workspace) return null;
  const admin = Boolean(S.snap?.access.admin);
  const workspaces = state.workspaces ?? [];
  const stopped = workspaces.filter((w) => !w.ready);
  const named = stopped.length > 0 && workspaces.length > 1;
  const first = stopped[0];
  // No workspace yet (#662): the first one is created by hand.
  const none = Boolean(state.none);
  const go = () =>
    none
      ? openSettings('workspaces')
      : first
        ? openSettings('integraciones', pageOf(first.missing), null, null, first.slug)
        : openSettings('integraciones', pageOf(state.missing));

  let text: string;
  if (none) text = 'Todavía no hay un workspace: se crea en Ajustes → Workspaces, y sus repositorios se suman en su página de GitHub.';
  else if (!named) text = `Falta ${missingText(state.missing)}.`;
  else if (stopped.length === 1) text = `en ${first.name}. Falta ${missingText(first.missing)}.`;
  else text = `en ${stopped.map((w) => `${w.name} (falta ${missingText(w.missing)})`).join(' ni en ')}.`;

  return (
    <div className="int-notice" role="status">
      <span>
        <b>ronin no toma trabajo{named ? '' : '.'}</b> {text}
        {admin ? '' : ' Un administrador lo hace en Ajustes → Workspaces.'}
      </span>
      {admin ? (
        <button className="btn-s" onClick={go}>
          {none ? 'Crear workspace' : 'Configurar'}
        </button>
      ) : null}
    </div>
  );
}
