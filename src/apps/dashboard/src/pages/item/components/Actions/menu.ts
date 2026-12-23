import type { Action } from '@apps/dashboard/src/pages/item/model.js';

// What the Acciones menu lists of the item's list (#1081): only its own. The
// head's (Aprobar, Cerrar) and the threads' (Resolver) are drawn
// where they go, so the menu doesn't repeat them.

// Destrabar goes with every tab: a blocked issue opens on its PR's. So do
// the writes that didn't go out, the issue's and its PR's, the work's pause (#973)
// and cancelling what runs for it (#1192).
const EVERY_TAB = new Set(['unblock', 'retry-writes', 'discard-writes', 'pause-work', 'resume-work', 'cancel-run', 'refresh']);

// An issue with its PR (`hosted`, its number): the PR's tabs offer what's
// asked on the PR, the Issue tab what's asked on the issue. Both at once
// were too many.
export function menuActions(actions: Action[] | undefined, hosted: number | undefined, doc: string | null): Action[] | undefined {
  return actions?.filter((a) => a.place === 'menu' && (EVERY_TAB.has(a.id) || hosted === undefined || (a.target === hosted) === (doc !== 'issue')));
}
