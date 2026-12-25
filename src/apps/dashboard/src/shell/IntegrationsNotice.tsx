import { missingText } from '../lib/integrations.js';
import { openSettings, S } from './state.js';

// Above every page while a workspace lacks one of its integrations (#501):
// ronin takes no work in it until then, and says what's missing. With more
// than one workspace, it says which (only of the repos the person sees). An
// admin goes to that workspace's page from here, to the
// integration's own page when only one is missing; the rest know whom to
// ask. The workspace's page says it itself.
// Only of a workspace that worked before and lost something: one still
// being set up (#1438), also without repos yet, which `workspaces` doesn't
// list, has its card in Hoy and its bar in Ajustes.

// The integration's page when only that is missing.
const pageOf = (missing: readonly string[]) =>
  (missing.length === 1 ? ({ agent: 'claude', code: 'github', levels: 'modelos' } as Record<string, string>)[missing[0]] : undefined) ?? null;

export function IntegrationsNotice() {
  const state = S.snap?.integrations;
  if (!state || state.ready) return null;
  if (S.page === 'ajustes' && S.aj.sec === 'workspaces' && S.aj.workspace) return null;
  const admin = Boolean(S.snap?.access.admin);
  const workspaces = state.workspaces ?? [];
  const stopped = workspaces.filter((w) => !w.ready && w.worked !== false);
  const first = stopped[0];
  if (!first) return null;
  const named = workspaces.length > 1;
  const go = () => openSettings('integraciones', pageOf(first.missing), null, null, first.slug);

  let text: string;
  if (!named) text = `Falta ${missingText(first.missing)}.`;
  else if (stopped.length === 1) text = `en ${first.name}. Falta ${missingText(first.missing)}.`;
  else text = `en ${stopped.map((w) => `${w.name} (falta ${missingText(w.missing)})`).join(' ni en ')}.`;

  return (
    <div className="int-notice" role="status">
      <span>
        <b>No se toma trabajo{named ? '' : '.'}</b> {text}
        {admin ? '' : ' Un administrador lo hace en Ajustes → Workspaces.'}
      </span>
      {admin ? (
        <button className="btn-s" onClick={go}>
          Configurar
        </button>
      ) : null}
    </div>
  );
}
