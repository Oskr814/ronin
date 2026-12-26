import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { returnToBox } from './draft.js';

// The chat beside the list (#1467): the request it's on, while it's read or
// when it was only a question, and what was written and misses its
// application. Kept while they're elsewhere.

export interface Waiting {
  text: string;
  images: string[];
  at: string;
}

export const listDraft = (email: string) => `${email}:list`;
export const requestDraft = (email: string, n: number) => `${email}:${n}`;

export function useTalk(email: string) {
  const [talk, setTalk] = useViewState<number | null>('my-requests.talk', null);
  const [waiting, setWaiting] = useViewState<Waiting | null>('my-requests.waiting', null);
  // Free for another request: the one it was on goes on in «En curso».
  const clear = () => {
    if (waiting) returnToBox(listDraft(email), waiting);
    setWaiting(null);
    setTalk(null);
  };

  return { talk, setTalk, waiting, setWaiting, clear };
}
export type Talk = ReturnType<typeof useTalk>;
