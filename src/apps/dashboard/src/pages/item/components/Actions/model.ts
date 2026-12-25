import { repoShort } from '@apps/dashboard/src/shell/state.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';

// What the item's actions dialog says and does, without React.

// How long an action waits for the server's answer. The comment is usually
// out within a few seconds; past this, the answer was lost on the way (a
// phone whose connection to the tailnet dropped), and waiting longer would
// leave the dialog on "Comentando…" for good.
export const ACTION_TIMEOUT_MS = 30_000;

// The ones that close the issue; and the ones that leave a comment only
// when something was written.
export const CLOSES = new Set(['close-issue', 'finish-work', 'discard-work']);
export const SILENT = new Set(['assign', 'rerun-checks', ...CLOSES]);
// What's done to an issue of another tracker ronin doesn't have yet (#699): no comment, to the model.
export const FROM_TRACKER = new Set(['assign', 'spec', 'explore']);
// Pausing or resuming a work (#973): to the model, on a work of any tracker, without a comment.
// So is cancelling what runs for it, which pauses it (#1192).
export const PAUSES = new Set(['pause-work', 'resume-work', 'cancel-run']);
const cancelling = (action: Action) => action.id === 'cancel-run';
const pausing = (action: Action) => action.id === 'pause-work';

// Delegar, or Retomar on one whose work had ended (#1423).
export const verbs = (action: Action) =>
  action.resumes ? { to: 'retomar', you: 'retomas', past: 'retomaste' } : { to: 'delegar', you: 'delegas', past: 'delegaste' };
export const delegatedText = (action: Action) =>
  `Listo: lo ${verbs(action).past}. ${action.resumes?.onChange ? 'Sigue con lo que quedó abierto.' : 'Empieza enseguida.'}`;

export interface Asked {
  item: string;
  action: Action;
  // Asked again after it failed: what was written, and why it didn't go.
  retry?: { text: string; app: string; repo?: string; error: string };
}

// `…` stands for the text: filled as it's typed, left out when the text is optional and empty.
// `{app}`, for the app picked. On one line, as the server writes it.
export function typedText(action: Action, text: string): string {
  return action.apps && action.id !== 'preview' ? text.trim().replace(/\s+/g, ' ') : text.trim();
}

export function previewText(action: Action, typed: string, app: string): string {
  return (
    !action.text
      ? action.preview
      : typed
        ? action.preview.replace('…', typed)
        : action.text.required
          ? action.preview
          : action.preview.replace(/(\n\n| )?…$/, '')
  ).replace('{app}', app);
}

// Where an approved spec goes in its tracker (#1141): what groups its parts, with the spec in it.
function approvedIn(tracker: string): string {
  if (/linear/i.test(tracker))
    return 'Se crea un proyecto en Linear con el spec en sus documentos, el issue pasa al proyecto y ahí se arman sus partes, una por sub-issue';
  if (/jira/i.test(tracker)) return 'Se crea en JIRA el épico de sus partes, con el spec en su descripción, y sus partes se arman en él';

  return `El spec queda al final del issue y sus partes se arman en ${tracker}, una por sub-issue`;
}

// What's in the conversation while it's being done, when it leaves no comment.
export function noteText(action: Action): string {
  if (action.id === 'assign') return `Lo ${verbs(action).you}.`;
  if (action.id === 'rerun-checks') return 'Relanzas los checks que fallaron.';
  if (action.id === 'finish-work') return 'Lo marcas como hecho.';

  return action.id === 'discard-work' ? 'Lo descartas.' : 'Lo cierras como no planeado.';
}

// What the dialog says is done, and as whom.
export function saidText(action: Action, { me, tracker, repo, typed }: { me: string; tracker: string; pr: string; repo: string; typed: string }): string {
  if (cancelling(action)) return `Como ${me}, cortas al agente ahora y el trabajo queda pausado hasta que alguien lo reanude. No se escribe nada en ${tracker}`;
  if (PAUSES.has(action.id))
    return pausing(action)
      ? `Como ${me}, lo pausas: no empieza nada más de este trabajo hasta que alguien lo reanude. No se escribe nada en ${tracker}`
      : `Como ${me}, lo reanudas: sigue en el siguiente tick`;
  const done = (action.id === 'finish-work' ? 'lo marcas como hecho' : 'lo descartas') + ': se deja de trabajar';
  // Delegating and closing comment only when there's something to say; on a
  // work of another tracker (no number), only delegating, as ronin.
  return action.opens === 'spec'
    ? `Conversas en el chat del issue, como ${me}, y el borrador crece en la pestaña Spec: no se escribe nada en ${tracker}`
    : action.opens === 'spec-approve'
      ? `Como ${me}, lo apruebas: queda fijo. ${approvedIn(tracker)}`
      : action.target === undefined
        ? action.id === 'link-pr'
          ? `Como ${me}, lo vinculas a este issue y ${tracker} muestra su enlace. No se trabaja en él`
          : action.id === 'replace-pr'
            ? `Como ${me}, cierras el anterior en GitHub con un comentario que apunta al nuevo, y vinculas el nuevo a este issue y a ${tracker}`
            : action.id === 'unlink-pr'
              ? `Como ${me}, lo desvinculas y su enlace sale de ${tracker}`
              : action.id === 'unblock'
                ? `Lo pides como ${me}: el trabajo sigue, sin escribir nada en ${tracker}`
                : action.id === 'assign'
                  ? `Lo ${verbs(action).you} como ${me}${action.repos && repo ? `, en ${repoShort(repo)}` : ''}: ${tracker} lo muestra delegado${typed ? ', con el contexto como comentario, a pedido tuyo' : ', sin comentario'}`
                  : FROM_TRACKER.has(action.id)
                    ? `Lo pides como ${me}: no se escribe nada en ${tracker}, la respuesta queda en el ítem`
                    : `Como ${me}, ${done} y ${tracker} lo muestra cerrado`
        : action.id === 'assign'
          ? typed
            ? `Comentas en #${action.target} y lo ${verbs(action).you}, como ${me}`
            : `Lo ${verbs(action).you} como ${me}, sin comentario`
          : action.id === 'close-issue'
            ? typed
              ? `Comentas en #${action.target} y lo cierras como no planeado, como ${me}`
              : `Lo cierras como no planeado, como ${me}, sin comentario`
            : action.id === 'finish-work' || action.id === 'discard-work'
              ? typed
                ? `Comentas en #${action.target} como ${me} y ${done}`
                : `Como ${me}, sin comentario, ${done}`
              : action.id === 'rerun-checks'
                ? `GitHub los vuelve a correr, como ${me}: no se comenta nada`
                : action.id === 'retry-writes'
                  ? `Lo pides como ${me}: se vuelven a mandar a GitHub ya, y después las que esperaban`
                  : action.id === 'discard-writes'
                    ? `Lo pides como ${me}: no se mandan, GitHub queda como está y salen las que esperaban`
                    : action.direct
                      ? `Lo pides como ${me}: no se escribe nada en GitHub, la respuesta queda en el ítem`
                      : `Comentas en #${action.target} como ${me}`;
}

// What starting from the branch picked means, after what the dialog says (#1040).
export function baseText(base: { name: string; root: string; valid: boolean }, pr: string): string {
  if (!base.valid) return '. Elige una rama que exista';
  if (!base.root || base.name === base.root) return '';

  return `. Parte de ${base.name} y abre su ${pr} contra ella. Cuando ${base.name} llegue a ${base.root}, pasa a ${base.root} y se rebasa`;
}

// What Ctrl Enter does, on the dialog's foot.
export function hintVerb(action: Action): string {
  if (cancelling(action)) return 'cancelar la corrida';
  if (PAUSES.has(action.id)) return pausing(action) ? 'pausar' : 'reanudar';
  return action.id === 'assign'
    ? verbs(action).to
    : action.id === 'link-pr'
      ? 'vincular'
      : action.id === 'replace-pr'
        ? 'reemplazar'
        : action.id === 'unlink-pr'
          ? 'desvincular'
          : CLOSES.has(action.id)
            ? 'cerrar'
            : action.id === 'rerun-checks'
              ? 'relanzar'
              : action.direct || action.target === undefined
                ? 'pedir'
                : 'comentar';
}

// The dialog's button.
export function confirmLabel(action: Action): string {
  if (cancelling(action)) return 'Cancelar la corrida';
  if (PAUSES.has(action.id)) return pausing(action) ? 'Pausar' : 'Reanudar';
  return action.id === 'assign'
    ? action.label
    : action.id === 'link-pr'
      ? 'Vincular'
      : action.id === 'replace-pr'
        ? 'Reemplazar'
        : action.id === 'unlink-pr'
          ? 'Desvincular'
          : action.id === 'close-issue'
            ? 'Cerrar el issue'
            : action.id === 'finish-work'
              ? 'Marcar como hecho'
              : action.id === 'discard-work'
                ? 'Descartar'
                : action.id === 'rerun-checks'
                  ? 'Relanzar'
                  : action.id === 'unblock'
                    ? action.direct
                      ? 'Destrabar'
                      : 'Comentar y destrabar'
                    : action.id === 'retry-writes'
                      ? 'Reintentar'
                      : action.id === 'discard-writes'
                        ? 'Descartar'
                        : action.direct
                          ? 'Pedir'
                          : 'Comentar';
}

// What a pull request linked, replaced or unlinked (#945, #956) needs from
// the dialog: the new one, and which of the issue's. Ready when both are.
export const LINKS = new Set(['link-pr', 'replace-pr', 'unlink-pr']);
export function linkReady(action: Action, pr: number | null, old: number | null): boolean {
  const needsNew = action.id === 'link-pr' || action.id === 'replace-pr';
  const needsOld = action.id === 'replace-pr' || action.id === 'unlink-pr';

  return (!needsNew || pr !== null) && (!needsOld || old !== null);
}

// What's said once it's done in the model, on a work of another tracker.
export function modelDoneText(
  action: Action,
  {
    pr,
    old,
    tracker,
    change,
    app,
    existing,
    ref,
  }: { pr: number | null; old: number | null; tracker: string; change: string; app: string; existing?: boolean; ref: (n: number) => string },
): string {
  const several = (action.linked?.length ?? 0) > 0;
  if (cancelling(action)) return 'Listo: la corrida se corta en unos segundos, y el trabajo queda pausado hasta Reanudar.';
  if (PAUSES.has(action.id))
    return pausing(action) ? 'Listo: lo pausaste. No se lanza nada más de este trabajo hasta Reanudar.' : 'Listo: lo reanudaste. Sigue en el siguiente tick.';

  return action.id === 'link-pr'
    ? `Listo: vinculaste ${ref(pr!)}. ${several ? `El issue pasa a la siguiente transición de ${tracker} cuando se mergee el último que quede abierto.` : `Cuando se mergee, el issue pasa a la siguiente transición de ${tracker}.`}`
    : action.id === 'replace-pr'
      ? `Listo: ${ref(old!)} se cerró con un comentario que apunta a ${ref(pr!)}, y ${ref(pr!)} está en el issue.`
      : action.id === 'unlink-pr'
        ? `Listo: desvinculaste ${ref(old!)}.`
        : action.id === 'unblock'
          ? 'Listo: el trabajo sigue.'
          : action.id === 'finish-work'
            ? 'Listo: lo marcaste como hecho.'
            : action.id === 'discard-work'
              ? 'Listo: lo descartaste.'
              : action.id === 'assign'
                ? delegatedText(action)
                : existing
                  ? 'Ya estaba pedido: está en curso.'
                  : action.id === 'spec'
                    ? `Listo: el spec llega en un ${change}. Se implementa cuando apruebas el ${change}.`
                    : `Listo: se explora ${app} con foco en lo que pide el issue. Las fichas quedan en el ${change} de exploración.`;
}
