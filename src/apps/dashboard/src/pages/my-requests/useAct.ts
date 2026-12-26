import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ended, LIST_KEY, ME_KEY, requestKey, type Detail } from './api.js';

// Something the person does on a request: sent once at a time, with the
// request as it is after it in the cache, or why it couldn't be.
export function useAct() {
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (change: () => Promise<Detail>): Promise<Detail | null> => {
    if (sending) return null;

    setSending(true);
    setError(null);
    try {
      const next = await change();
      queryClient.setQueryData(requestKey(next.number), next);
      void queryClient.invalidateQueries({ queryKey: LIST_KEY });
      void queryClient.invalidateQueries({ queryKey: ME_KEY });

      return next;
    } catch (e) {
      if (!ended(e)) setError((e as Error).message);

      return null;
    } finally {
      setSending(false);
    }
  };

  return { act, sending, error, setError };
}
