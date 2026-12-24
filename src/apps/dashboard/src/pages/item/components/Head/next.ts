import { dangerLast } from '@apps/dashboard/src/lib/MoreActions.js';
import type { Action, ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { menuActions } from '../Actions/menu.js';

// What the item's head shows: one button at most, with the step that comes
// next, and the rest in Acciones (AGENTS.md, «Los botones de acción»).

export interface HeadAction {
  id: string;
  label: string;
  help: string;
  command?: string;
  // The key that asks for it, on its button.
  key?: string;
  danger?: boolean;
  // The list's; without one, it's only the page's (finishing a review, an exploration's).
  action?: Action;
}

// The step that comes next, by order: what keeps the item from going on
// first, then what a person decides on its pull request.
const NEXT = ['retry-writes', 'resume-work', 'unblock', 'resolve-conflicts', 'approve-exploration', 'review', 'approve', 'approve-spec', 'merge', 'assign'];
// With an agent on it, only what doesn't touch its work.
const WHILE_RUNNING = new Set(['retry-writes', 'resume-work', 'approve-exploration', 'approve-spec']);

const ENDS = new Set(['cancel-run', 'discard-writes', 'discard-work', 'close-issue']);

// On its button: the head already says of which pull request it is, and why.
function shortLabel(action: HeadAction, task: boolean): string {
  if (action.id === 'retry-writes') return 'Reintentar';
  if (action.id === 'resolve-conflicts') return 'Resolver conflictos';
  if (action.id === 'unblock' && task) return 'Marcar como hecho';

  return action.label;
}

const toHead = (action: Action): HeadAction => ({
  id: action.id,
  label: action.label,
  help: action.help,
  command: action.place === 'menu' ? action.command : undefined,
  key: action.id === 'approve' ? 'A' : undefined,
  danger: ENDS.has(action.id),
  action,
});

export interface HeadOptions {
  // With the repo's `acciones` permission.
  can: boolean;
  // Importing it is the next step: its button is the page's (ImportButton).
  importing: boolean;
  // Only the page's: the review of a draft or one started, and an exploration's.
  own: HeadAction[];
}

export function headActionsOf(v: ItemPage, { can, importing, own }: HeadOptions): { next: HeadAction | null; rest: HeadAction[] } {
  const listed = can ? (v.detail?.data?.actions ?? []) : [];
  const hosted = v.item.kind === 'issue' ? v.detail?.data?.pr?.number : undefined;
  const all = [...listed.filter((a) => a.place === 'menu' || a.place === 'head').map(toHead), ...own];
  const running = v.item.status === 'running' && !v.item.paused;

  const isNext = (a: HeadAction) => (a.id === 'resolve-conflicts' ? Boolean(a.action?.primary) : true);
  const nextId = importing ? undefined : NEXT.find((id) => (!running || WHILE_RUNNING.has(id)) && all.some((a) => a.id === id && isNext(a)));
  const found = all.find((a) => a.id === nextId);
  const next = found ? { ...found, label: shortLabel(found, v.item.block?.waitingFor === 'task') } : null;

  // The menu goes by the tab: the issue's own on its tab, its pull request's on the others.
  const shown = new Set(menuActions(listed, hosted, v.doc)?.map((a) => a.id));
  const rest = all.filter((a) => a.id !== nextId && (!a.action || shown.has(a.action.id)));

  return { next, rest: dangerLast(rest) };
}
