import { useEffect, useRef, useState } from 'react';
import { ok } from '@ui/api-client.js';
import { client, params, type Detail } from './api.js';
import { returnToBox, type Draft } from './draft.js';
import { useAct } from './useAct.js';

// The message just sent (#1467), while it can be taken back to edit it, as
// in the team's chat (#1356): with Esc or its Editar button. How long is
// the server's to say, which doesn't read it before.

interface Held {
  n: number;
  message: number;
  // The box it came from.
  key: string;
  draft: Draft;
}

export interface Sent {
  held: Held | null;
  hold: (d: Detail, key: string, draft: Draft) => void;
  edit: () => Promise<void>;
  error: string | null;
}

export function useSent(): Sent {
  const [held, setHeld] = useState<Held | null>(null);
  const timer = useRef(0);
  const { act, error, setError } = useAct();
  useEffect(() => () => clearTimeout(timer.current), []);

  const hold: Sent['hold'] = (d, key, draft) => {
    clearTimeout(timer.current);
    setError(null);
    if (!d.takeBack) return setHeld(null);

    setHeld({ n: d.number, message: d.takeBack.message, key, draft });
    timer.current = window.setTimeout(() => setHeld(null), d.takeBack.ms);
  };
  const edit = async () => {
    if (!held) return;

    clearTimeout(timer.current);
    setHeld(null);
    if (await act(() => ok(client.requests[':n'].withdraw.$post({ ...params(held.n), json: { message: held.message } })))) returnToBox(held.key, held.draft);
  };

  return { held, hold, edit, error };
}
