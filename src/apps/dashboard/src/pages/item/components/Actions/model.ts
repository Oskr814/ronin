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

export interface Asked {
  item: string;
  action: Action;
  // Asked again after it failed: what was written, and why it didn't go.
  retry?: { text: string; app: string; error: string };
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

// What the dialog says is done, and as whom.
export function saidText(action: Action, { me, tracker, pr, repo, typed }: { me: string; tracker: string; pr: string; repo: string; typed: string }): string {
  const done = (action.id === 'finish-work' ? 'lo marcas como hecho' : 'lo descartas') + ': ronin deja de trabajarlo';
  // Delegating and closing comment only when there's something to say; on a
  // work of another tracker (no number), never.
  return action.opens === 'spec'
    ? `Conversas con ronin aquí, en la pestaña Issue, como ${me}: no se escribe nada en ${tracker}`
    : action.opens === 'spec-stop'
      ? `Lo detienes como ${me}: la conversación queda en el issue`
      : action.opens === 'spec-pr'
        ? `Se lo pides a ronin como ${me}: el ${pr} lo abre ronin, como draft`
        : action.target === undefined
          ? action.id === 'link-pr'
            ? `Como ${me}, lo vinculas a este issue y ${tracker} muestra su enlace. ronin no lo trabaja`
            : action.id === 'unlink-pr'
              ? `Como ${me}, lo desvinculas y su enlace sale de ${tracker}`
              : action.id === 'unblock'
                ? `Se lo pides a ronin como ${me}: retoma el trabajo, sin escribir nada en ${tracker}`
                : action.id === 'assign'
                  ? `Se lo delegas a ronin como ${me}${action.repos ? `, en ${repoShort(repo)}` : ''}: ${tracker} lo muestra delegado, sin comentario`
                  : FROM_TRACKER.has(action.id)
                    ? `Se lo pides a ronin como ${me}: no se escribe nada en ${tracker}, la respuesta queda en el ítem`
                    : `Como ${me}, ${done} y ${tracker} lo muestra cerrado`
          : action.id === 'assign'
            ? typed
              ? `Comentas en #${action.target} y se lo delegas a ronin, como ${me}`
              : `Se lo delegas a ronin como ${me}, sin comentario`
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
                    ? `Se lo pides a ronin como ${me}: las vuelve a mandar a GitHub ya, y después las que esperaban`
                    : action.id === 'discard-writes'
                      ? `Se lo pides a ronin como ${me}: no se mandan, GitHub queda como está y salen las que esperaban`
                      : action.direct
                        ? `Se lo pides a ronin como ${me}: no se escribe nada en GitHub, la respuesta queda en el ítem`
                        : `Comentas en #${action.target} como ${me}`;
}

// What Ctrl Enter does, on the dialog's foot.
export function hintVerb(action: Action): string {
  return action.id === 'assign'
    ? 'delegar'
    : action.id === 'link-pr'
      ? 'vincular'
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
  return action.id === 'assign'
    ? 'Delegar a ronin'
    : action.id === 'link-pr'
      ? 'Vincular'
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
