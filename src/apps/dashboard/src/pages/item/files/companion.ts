import { createContext, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { PrQuestion } from '@domains/review/companion/types.js';
import { itemParam } from '../model.js';

// A PR's companion (#898): Archivos saying it's open, which keeps the agent
// of the PR's workshop up while someone looks, for the changes asked of it;
// and what was asked of it about some lines before the chat took those
// questions (#959), read as it was.

export type { PrQuestion };

const prQuestionsKey = (key: string) => ['pr-questions', key];

// The companion goes after 3 minutes without hearing from an open Archivos.
const WATCH_MS = 60_000;

export function usePrQuestions(key: string, shown: boolean) {
  return useQuery({
    queryKey: prQuestionsKey(key),
    queryFn: async () => ((await ok(client.api.items[':id'].files.questions.$get({ param: itemParam(key) }))) as { questions?: PrQuestion[] }).questions ?? [],
    enabled: shown,
    staleTime: 5 * 60_000,
  });
}

// Says Archivos is open while the page is visible.
export function useWatch(key: string, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const say = () => {
      if (document.visibilityState === 'visible') void client.api.items[':id'].files.watch.$post({ param: itemParam(key) }).catch(() => {});
    };
    say();
    const timer = window.setInterval(say, WATCH_MS);
    document.addEventListener('visibilitychange', say);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', say);
    };
  }, [key, on]);
}

export interface AskAt {
  headSha: string;
  path: string;
  from: number | null;
  to: number | null;
  quote: string;
}

// What a draft «Cambio» does on a PR: it goes right away (#898, part 6), and
// ronin makes it in the PR's workshop, without pushing it. Null elsewhere.
export interface Asking {
  change: (at: Omit<AskAt, 'headSha'>, request: string) => Promise<boolean>;
}

export const AskContext = createContext<Asking | null>(null);
