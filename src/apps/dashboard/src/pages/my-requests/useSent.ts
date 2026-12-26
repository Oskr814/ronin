import { useEffect, useRef, useState } from 'react';
import { ok } from '@ui/api-client.js';
import { client, params, type Detail } from './api.js';
import { returnToBox, takeDraft, type Draft } from './draft.js';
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
  // The one that opened a request: the box of what's written to it since.
  since: string | null;
}

export interface Sent {
  held: Held | null;
  hold: (d: Detail, key: string, draft: Draft, since?: string) => void;
  edit: () => Promise<void>;
  error: string | null;
}

export function useSent(): Sent {
  const [held, setHeld] = useState<Held | null>(null);
  const timer = useRef(0);
  const { act, error, setError } = useAct();
  useEffect(() => () => clearTimeout(timer.current), []);

  const hold: Sent['hold'] = (d, key, draft, since) => {
    clearTimeout(timer.current);
    setError(null);
    if (!d.takeBack) return setHeld(null);

    setHeld({ n: d.number, message: d.takeBack.message, key, draft, since: since ?? null });
    timer.current = window.setTimeout(() => setHeld(null), d.takeBack.ms);
  };
  const edit = async () => {
    if (!held) return;

    clearTimeout(timer.current);
    setHeld(null);
    if (!(await act(() => ok(client.requests[':n'].withdraw.$post({ ...params(held.n), json: { message: held.message } }))))) return;

    // Its request is gone with it: what was being added goes back too.
    if (held.since) returnToBox(held.key, takeDraft(held.since));
    returnToBox(held.key, held.draft);
  };

  return { held, hold, edit, error };
}
