import { specIdFromBranch } from '@domains/model/stack.js';
import type { MergeReadiness } from '@domains/develop/merge.js';
import { sameIdentity, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { Discussion, ListedAction } from '../types.js';

// What a person decides on a pull request (#1081): approving it or a spec,
// asking for changes, merging or closing it, resolving its threads. In the item's list
// like the rest, so the page, what runs it and the chat go by the same rules.
// Running them is decision.ts and files-actions.ts.

export type DecideId = 'approve' | 'approve-spec' | 'request-changes' | 'merge' | 'close-pr' | 'resolve-thread' | 'reply-comment';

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

// Approved, and nobody asking for changes (#1170). Where the base has no rule
// about reviews, the integration decides nothing and the reviews say it.
export function isApproved(pr: Pick<Discussion, 'reviewDecision' | 'decisions'>): boolean {
  if (pr.reviewDecision) return pr.reviewDecision === 'APPROVED';

  const standing = (pr.decisions ?? []).map((d) => d.state);

  return standing.includes('APPROVED') && !standing.includes('CHANGES_REQUESTED');
}

// Why it isn't offered, for who asks for it anyway; null when it is.
// `merge`: whether the PR can be merged now, null when it isn't known.
export function refusalOf(id: DecideId, pr: Discussion, person: ActionPerson, exploration = false, merge: MergeReadiness | null = null): string | null {
  if (pr.state !== 'OPEN') return 'El pull request ya no está abierto.';
  if (id === 'resolve-thread') return pr.threads?.some((t) => !t.isResolved) ? null : 'El pull request no tiene conversaciones sin resolver.';
  // Answering a comment (#1080): from the chat, whoever may act on an open PR.
  if (id === 'reply-comment')
    return pr.comments.length || pr.reviews?.some((r) => r.body) || pr.threads?.length ? null : 'El pull request no tiene comentarios que responder.';
  if (exploration) return 'Una exploración se aprueba desde sus fichas.';

  const spec = isSpecPr(pr);
  if (id === 'approve-spec' && !spec) return 'El pull request no es un spec.';
  if ((id === 'approve' || id === 'request-changes') && spec)
    return 'El pull request es un spec: se aprueba como spec, y los cambios se piden en su conversación.';
  if (id === 'merge' && spec) return 'El pull request es un spec: al aprobarlo, ronin lo mergea.';
  if (pr.isDraft && !spec) return 'El pull request todavía es un borrador.';
  if ((id === 'approve' || id === 'approve-spec') && !canApprove(pr, person)) return 'No puedes aprobar tu propio pull request.';
  if ((id === 'approve' || id === 'approve-spec') && isApproved(pr)) return 'El pull request ya está aprobado.';
  if (id === 'request-changes' && isOwn(pr, person)) return 'No puedes pedir cambios en tu propio pull request.';
  if (id === 'merge' && !merge?.ready) return merge?.why ?? 'Todavía no se sabe si el pull request está listo para mergear.';

  return null;
}

type Written = Pick<ListedAction, 'label' | 'command' | 'help' | 'text'>;

const WRITTEN: Record<DecideId, Written> = {
  approve: { label: 'Aprobar', command: 'aprobar', help: 'Queda tu aprobación, con tu revisión pendiente si la hay.' },
  'approve-spec': { label: 'Aprobar el spec', command: 'aprobar el spec', help: 'ronin lo mergea y empieza sus partes.' },
  'request-changes': {
    label: 'Pedir cambios',
    command: 'pedir cambios',
    help: 'No se puede mergear hasta que lo apruebes o se descarte tu revisión.',
    text: { required: false, label: 'Qué hay que cambiar (opcional)', placeholder: 'Por ejemplo: falta el caso de un cliente sin pedidos' },
  },
  merge: { label: 'Mergear', command: 'mergear', help: 'Se mergea ahora, a tu nombre.' },
  'close-pr': {
    label: 'Cerrar',
    command: 'cerrar',
    help: 'Se cierra sin mergear, y se descarta tu revisión pendiente si la hay.',
    text: { required: false, label: 'Por qué (opcional): queda como comentario tuyo', placeholder: 'Por ejemplo: se resuelve con otro enfoque' },
  },
  'resolve-thread': { label: 'Resolver conversación', command: 'resolver', help: 'La conversación queda resuelta, a tu nombre.' },
  'reply-comment': { label: 'Publicar', command: 'responder', help: 'Las respuestas salen a tu nombre.' },
};

const ORDER: DecideId[] = ['approve', 'approve-spec', 'request-changes', 'merge', 'close-pr', 'resolve-thread', 'reply-comment'];

// Approving asks ronin for the merge too, but for one that can't be merged.
function helpOf(id: DecideId, pr: Discussion): string {
  const { help } = WRITTEN[id];

  return id === 'approve' && pr.mergeable !== 'CONFLICTING' ? `${help} ronin lo mergea cuando pasen los checks.` : help;
}

// `preview` is empty: none of them is a command left as a comment.
export function decideActions(pr: Discussion | undefined, person: ActionPerson, exploration = false, merge: MergeReadiness | null = null): ListedAction[] {
  if (!pr) return [];

  return ORDER.filter((id) => refusalOf(id, pr, person, exploration, merge) === null).map((id) => ({
    id,
    ...WRITTEN[id],
    help: helpOf(id, pr),
    target: pr.number,
    preview: '',
  }));
}
