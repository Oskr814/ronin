import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';
import { useShell, useShellVersion, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { decideAction, deciding, type Decide } from '@apps/dashboard/src/pages/item/Decide.js';
import { GhPill, ghStateOf, itemParam, pillOf, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';

// The state of the item's pull request, and what changes it (#1198), as
// GitHub has it: back to a draft, ready for review, closing it. On an
// issue's page it's its open pull request's; a spec's keeps the issue's
// own, since each part has its page. With nothing to change, only the state.

type Move = 'draft' | 'ready';

const MOVES: Array<{ id: string; move: Move }> = [
  { id: 'to-ready', move: 'ready' },
  { id: 'to-draft', move: 'draft' },
];

export function StateChip({ v, decide, parts }: { v: ItemPage; decide: Decide; parts: boolean }) {
  useShellVersion();
  const shell = useShell();
  const w = useWords()(v.item.repo);
  const { open, toggle, ref } = usePopup<HTMLSpanElement>();
  // Shown the moment it's asked, until the page is read again.
  const [going, setGoing] = useState<Move | null>(null);
  const d = v.detail?.data;
  const pr = d?.pr;
  const moves = MOVES.flatMap(({ id, move }) => {
    const action = d?.actions?.find((a) => a.id === id);

    return action ? [{ action, move }] : [];
  });
  const close = decideAction(v, 'close');

  if (!pr || (!moves.length && !close)) return <GhPill item={v.item} d={d} />;

  const own = ghStateOf(v.item, d) ?? 'open';
  const ofPr = v.item.kind === 'pr' || (own === 'open' && !parts);
  const state = ofPr ? ((going ? going === 'draft' : pr.isDraft) ? 'draft' : 'open') : own;
  const kind = ofPr ? 'pr' : v.item.kind;
  const [cls, label, says] = pillOf(kind, state, w) ?? ['neutral', 'Estado', ''];

  const change = async (move: Move) => {
    const shown = clickTimer('decision');
    toggle();
    setGoing(move);
    try {
      const sent = (await ok(client.api.items[':id'].decision.$post({ param: itemParam(v.item.id), json: { decision: move } }))) as { url?: string };
      shell.toast(move === 'draft' ? 'Volvió a borrador.' : 'Quedó listo para review.', sent.url);
      const read = v.files.reread();
      shown(read);
      await read;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`${move === 'draft' ? 'No volvió a borrador' : 'No quedó listo para review'}: ${(e as Error).message}`);
    } finally {
      setGoing(null);
    }
  };

  return (
    <span className="chip-m" ref={ref}>
      <button
        className={`ghs ${cls}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={ofPr ? `${says} (${w.change.ref(pr.number)})` : says}
        disabled={going !== null || deciding(v.item.id)}
        onClick={toggle}
      >
        <GhIcon kind={kind} state={state} />
        {label} ▾
      </button>
      {open && (
        <div className="menu start" role="menu" aria-label={`Estado (${w.change.ref(pr.number)})`}>
          {moves.map(({ action, move }) => (
            <button key={action.id} role="menuitem" onClick={() => void change(move)}>
              <b>{action.label}</b>
              <small>{action.help}</small>
            </button>
          ))}
          {close && (
            <button
              role="menuitem"
              className="danger"
              onClick={(e) => {
                e.stopPropagation();
                toggle();
                decide.open('close');
              }}
            >
              <b>Cerrar {w.change.the}</b>
              <span className="k">X</span>
              <small>{close.help}</small>
            </button>
          )}
        </div>
      )}
    </span>
  );
}
