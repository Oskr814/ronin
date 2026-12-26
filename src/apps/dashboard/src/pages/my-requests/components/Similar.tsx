import { ok } from '@ui/api-client.js';
import { ago, useNow } from '@ui/time.js';
import { client, params, type AskMessage } from '../api.js';
import { otherState, statusOf } from '../model.js';
import { useAct } from '../useAct.js';

// The requests that already exist like what they wrote (#1467), as the
// issues when reporting an error: a list to open any of them.
export function Similar({ found, asks, open }: { found: NonNullable<AskMessage['similar']>; asks: boolean; open: (n: number) => void }) {
  const now = useNow();

  return (
    <div className="md">
      <ul>
        {found.map((r) => (
          <li key={r.number}>
            <a
              href={`/pedidos/${r.number}`}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;

                event.preventDefault();
                open(r.number);
              }}
            >
              {r.title}
            </a>{' '}
            <span className="rep-when">
              P-{r.number}, {r.by ? `de ${r.by}` : 'tuyo'} · {r.by ? otherState(r.status) : statusOf(r.status)[1]}, {ago(r.createdAt, now)}
            </span>
          </li>
        ))}
      </ul>
      {asks && <p>¿Es alguno de estos?</p>}
    </div>
  );
}

export function SameButtons({ n }: { n: number }) {
  const { act, sending, error } = useAct();
  const say = (same: boolean) => void act(() => ok(client.requests[':n'].similar.$post({ ...params(n), json: { same } })));

  return (
    <>
      <div className="cv-acts">
        <button type="button" className="btn-s primary" disabled={sending} onClick={() => say(false)}>
          No es ninguno
        </button>
        <button type="button" className="btn-s" disabled={sending} onClick={() => say(true)}>
          Ya está pedido
        </button>
      </div>
      {error && <p className="bad">{error}</p>}
    </>
  );
}
