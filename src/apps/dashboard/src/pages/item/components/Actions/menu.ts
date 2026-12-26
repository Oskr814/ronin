import type { Action } from '@apps/dashboard/src/pages/item/model.js';

// What the Acciones menu lists of the item's list (#1081): its own and the
// head's decisions (Aprobar, Pedir cambios), but for the one that is the
// head's button (../Head/next.ts). The threads' (Resolver) and the state's
// (Cerrar) are drawn where they go, so the menu doesn't repeat them.

// Destrabar goes with every tab: a blocked issue opens on its PR's. So do
// the writes that didn't go out, the issue's and its PR's, the work's pause (#973)
// and cancelling what runs for it (#1192).
const EVERY_TAB = new Set(['unblock', 'retry-writes', 'discard-writes', 'pause-work', 'resume-work', 'cancel-run', 'refresh', 'approve-spec']);

// What a pull request offers and the menu leaves out: asked in the chat, in
// the person's words (its preview's data, starting it over, bringing the
// branch up to date with no conflicts to solve), or on the preview's chip
// (taking it down). They stay in the list: the chat and the chip run them.
function askedElsewhere(action: Action): boolean {
  if (action.id === 'resolve-conflicts') return !action.primary;
  if (action.id === 'preview') return Boolean(action.rebuilds);

  return action.id === 'preview-data' || action.id === 'preview-stop';
}

// An issue with its PR (`hosted`, its number): the PR's tabs offer what's
// asked on the PR, the Issue tab what's asked on the issue. Both at once
// were too many.
export function menuActions(actions: Action[] | undefined, hosted: number | undefined, doc: string | null): Action[] | undefined {
  return actions?.filter(
    (a) =>
      (a.place === 'menu' || a.place === 'head') &&
      !askedElsewhere(a) &&
      (EVERY_TAB.has(a.id) || hosted === undefined || (a.target === hosted) === (doc !== 'issue')),
  );
}
