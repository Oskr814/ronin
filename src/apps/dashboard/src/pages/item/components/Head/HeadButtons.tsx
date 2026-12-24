import type { ReactNode } from 'react';
import { useSession, useShell, useShellVersion, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { deciding } from '@apps/dashboard/src/pages/item/Decide.js';
import type { ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { reviewLabel } from '@apps/dashboard/src/pages/item/Review.js';
import { ActionsMenu } from '../Actions/ActionsMenu.js';
import { githubUrl } from '../Item/model.js';
import type { HeadAction } from './next.js';

// The head's buttons: the next step, filled and first, and Acciones with the
// rest. What each one does is the page's (Item.tsx).

// The actions the list doesn't have, since they aren't asked of the server:
// finishing a review, or an exploration's (#93).
export function useOwnActions(v: ItemPage | null): HeadAction[] {
  const w = useWords()(v?.item.repo ?? '');
  const session = useSession();
  if (!v) return [];
  const own: HeadAction[] = [];
  const pending = v.files.pending.length;

  if (v.draftReview || (pending > 0 && v.heads.length > 0))
    own.push({
      id: pending ? 'review' : 'start-review',
      label: pending ? `Terminar revisión (${pending})` : reviewLabel(v, w),
      help: pending ? 'Manda tus comentarios, con tu decisión.' : 'Con un resumen y, si quieres, tu decisión.',
    });

  if (v.detail?.data?.exploration) {
    own.push(
      { id: 'approve-exploration', label: 'Finalizar', help: `Termina la revisión: aprueba las fichas que quedan y mergea ${w.change.the}.` },
      { id: 'general', label: 'Comentario general', help: 'Sobre varias fichas a la vez.' },
    );
    if (v.exploration && session.can(v.item.repo, 'acciones'))
      own.push({ id: 'explore-now', label: 'Explorar ahora', help: `Otra corrida de exploración de ${v.exploration.app}.` });
    if (githubUrl(v.item)) own.push({ id: 'open-pr', label: `Abrir ${w.change.the} en GitHub`, help: 'En otra pestaña.' });
  }

  return own;
}

export function HeadButtons({
  v,
  next,
  rest,
  custom,
  menu,
  setMenu,
  pick,
}: {
  v: ItemPage;
  next: HeadAction | null;
  rest: HeadAction[];
  // A next step with a button of its own (Importar).
  custom?: ReactNode;
  menu: boolean;
  setMenu: (open: boolean) => void;
  pick: (action: HeadAction) => void;
}) {
  useShellVersion();

  return (
    <>
      {custom}
      {next && (
        <button
          className="btn-s primary"
          data-action={next.id}
          title={next.key ? `${next.help} (${next.key})` : next.help}
          // Held while a decision is on its way: one at a time.
          disabled={deciding(v.item.id)}
          onClick={(e) => {
            e.stopPropagation();
            pick(next);
          }}
        >
          {next.label}
          {next.key && (
            <>
              {' '}
              <kbd>{next.key}</kbd>
            </>
          )}
        </button>
      )}
      <ActionsMenu actions={rest} open={menu} setOpen={setMenu} pick={pick} />
    </>
  );
}

// Which page action an exploration's or a review's button asks for.
export function usePageAction(open: { review: () => void; exploration: (action: 'general' | 'approve') => void }) {
  const shell = useShell();

  return (v: ItemPage, id: string): boolean => {
    if (id === 'review' || id === 'start-review') open.review();
    else if (id === 'approve-exploration') open.exploration('approve');
    else if (id === 'general') open.exploration('general');
    else if (id === 'explore-now' && v.exploration) shell.exploreNow(v.item.repo, v.exploration.app);
    else if (id === 'open-pr') window.open(githubUrl(v.item)!, '_blank', 'noopener');
    else return false;

    return true;
  };
}
