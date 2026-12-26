import { usePopup } from '@apps/dashboard/src/lib/popup.js';
import { HistoryMenu } from '@apps/dashboard/src/shell/context/HistoryMenu.js';
import { WORKING, type Row } from '../api.js';
import { stateOf } from '../model.js';

// The chat's menu for the role Pedidos (#1467): a new request, leaving what's
// going as it is, and theirs, each with its own conversation.
export interface Others {
  rows: Row[];
  // A new request, in an empty chat.
  start: () => void;
  // Another's conversation, in the same chat.
  pick: (n: number) => void;
  // One the conversation names: its page.
  open: (n: number) => void;
}

const stateIn = (r: Row) => (r.talk ? (WORKING.includes(r.status) ? 'Leyendo lo que escribiste' : 'Conversación') : stateOf(r)[1]);

export function History({ others, current, started }: { others: Others; current: number | null; started: boolean }) {
  const pop = usePopup<HTMLDivElement>();
  const pick = (n: number) => {
    pop.toggle();
    if (n !== current) others.pick(n);
  };

  return (
    <HistoryMenu pop={pop} title="Tus pedidos" add="Nuevo pedido" started={started} onAdd={others.start}>
      {!others.rows.length && <p className="d">Todavía no hay pedidos.</p>}
      {others.rows.map((r) => (
        <button key={r.number} type="button" role="menuitemradio" aria-checked={r.number === current} onClick={() => pick(r.number)}>
          <b>{r.title}</b>
          <span className="d">{stateIn(r)}</span>
        </button>
      ))}
    </HistoryMenu>
  );
}
