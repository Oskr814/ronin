import { specIdFromBranch } from '@domains/model/stack.js';
import { sameIdentity, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { Discussion, ListedAction } from '../types.js';

// What a person decides on a pull request (#1081): approving it or a spec,
// asking for changes, closing it, resolving its threads. In the item's list
// like the rest, so the page, what runs it and the chat go by the same rules.
// Running them is decision.ts and files-actions.ts.

export type DecideId = 'approve' | 'approve-spec' | 'request-changes' | 'close-pr' | 'resolve-thread';

export interface ActionPerson {
  // With the repo's `acciones` permission.
  can: boolean;
  // Their account in the repo's integration; null until they connect it:
  // the actions are offered, and running one asks to connect it.
  identity: IdentityRef | null;
  // The account ronin writes with: theirs too in a personal install.
  ronin: IdentityRef | null;
}

// A spec ronin wrote (/spec), on any tracker: its branch is
// ronin/<issue>/spec, with the work's key for one that isn't GitHub's
// (ronin/eng-12/spec).
export const isSpecPr = (pr: Pick<Discussion, 'headRefName'>) => specIdFromBranch(pr.headRefName ?? '') !== null;

const isOwn = (pr: Discussion, person: ActionPerson) => sameIdentity(pr.authorRef ?? null, person.identity);

// The integration doesn't let an author approve their own; where ronin
// writes with their account, the approval stays in ronin (#658).
const canApprove = (pr: Discussion, person: ActionPerson) => !isOwn(pr, person) || sameIdentity(person.identity, person.ronin);

// Why it isn't offered, for who asks for it anyway; null when it is.
export function refusalOf(id: DecideId, pr: Discussion, person: ActionPerson, exploration = false): string | null {
  if (pr.state !== 'OPEN') return 'El pull request ya no está abierto.';
  if (id === 'resolve-thread') return pr.threads?.some((t) => !t.isResolved) ? null : 'El pull request no tiene conversaciones sin resolver.';
  if (exploration) return 'Una exploración se aprueba desde sus fichas.';

  const spec = isSpecPr(pr);
  if (id === 'approve-spec' && !spec) return 'El pull request no es un spec.';
  if ((id === 'approve' || id === 'request-changes') && spec)
    return 'El pull request es un spec: se aprueba como spec, y los cambios se piden en su conversación.';
  if (pr.isDraft && !spec) return 'El pull request todavía es un borrador.';
  if ((id === 'approve' || id === 'approve-spec') && !canApprove(pr, person)) return 'No puedes aprobar tu propio pull request.';
  if (id === 'request-changes' && isOwn(pr, person)) return 'No puedes pedir cambios en tu propio pull request.';

  return null;
}

type Written = Pick<ListedAction, 'label' | 'command' | 'help' | 'text'>;

const WRITTEN: Record<DecideId, Written> = {
  approve: { label: 'Aprobar', command: 'aprobar', help: 'Queda tu aprobación, con tu revisión pendiente si la hay.' },
  'approve-spec': { label: 'Aprobar el spec', command: 'aprobar el spec', help: 'ronin lo mergea y empieza sus slices.' },
  'request-changes': {
    label: 'Pedir cambios',
    command: 'pedir cambios',
    help: 'No se puede mergear hasta que lo apruebes o se descarte tu revisión.',
    text: { required: false, label: 'Qué hay que cambiar (opcional)', placeholder: 'Por ejemplo: falta el caso de un cliente sin pedidos' },
  },
  'close-pr': {
    label: 'Cerrar',
    command: 'cerrar',
    help: 'Se cierra sin mergear, y se descarta tu revisión pendiente si la hay.',
    text: { required: false, label: 'Por qué (opcional): queda como comentario tuyo', placeholder: 'Por ejemplo: se resuelve con otro enfoque' },
  },
  'resolve-thread': { label: 'Resolver conversación', command: 'resolver', help: 'La conversación queda resuelta, a tu nombre.' },
};

const ORDER: DecideId[] = ['approve', 'approve-spec', 'request-changes', 'close-pr', 'resolve-thread'];

// Approving asks ronin for the merge too, but for one that can't be merged.
function helpOf(id: DecideId, pr: Discussion): string {
  const { help } = WRITTEN[id];

  return id === 'approve' && pr.mergeable !== 'CONFLICTING' ? `${help} ronin lo mergea cuando pasen los checks.` : help;
}

// `preview` is empty: none of them is a command left as a comment.
export function decideActions(pr: Discussion | undefined, person: ActionPerson, exploration = false): ListedAction[] {
  if (!pr) return [];

  return ORDER.filter((id) => refusalOf(id, pr, person, exploration) === null).map((id) => ({
    id,
    ...WRITTEN[id],
    help: helpOf(id, pr),
    target: pr.number,
    preview: '',
  }));
}
