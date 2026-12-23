import { useSyncExternalStore } from 'react';

// Whether the page is as narrow as a phone's, where a finding's card is a
// sheet at the foot: the same width as in app.css.

const query = () => (typeof matchMedia === 'function' ? matchMedia('(max-width: 760px)') : null);

function subscribe(changed: () => void): () => void {
  const q = query();
  q?.addEventListener?.('change', changed);

  return () => q?.removeEventListener?.('change', changed);
}

export const usePhone = (): boolean => useSyncExternalStore(subscribe, () => query()?.matches ?? false);
