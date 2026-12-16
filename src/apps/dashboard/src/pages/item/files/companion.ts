import { createContext, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { PrQuestion } from '@domains/review/companion/types.js';
import { itemParam } from '../model.js';

// A PR's companion (#898): what's asked about the lines selected in
// Archivos, answered by the agent of the PR's workshop, and Archivos saying
// it's open, which keeps that agent up while someone looks.

export type { PrQuestion };

export const prQuestionsKey = (key: string) => ['pr-questions', key];

// While one waits, read again every so often: the live stream says when
// it's answered, this is for a dashboard without it.
const WAITING_MS = 4_000;
// The companion goes after 3 minutes without hearing from an open Archivos.
const WATCH_MS = 60_000;

export const waiting = (q: PrQuestion) => q.status === 'pending' || q.status === 'answering';

export function usePrQuestions(key: string, shown: boolean) {
  return useQuery({
    queryKey: prQuestionsKey(key),
    queryFn: async () => ((await ok(client.api.items[':id'].files.questions.$get({ param: itemParam(key) }))) as { questions?: PrQuestion[] }).questions ?? [],
    enabled: shown,
    staleTime: 30_000,
    refetchInterval: (q) => (q.state.data?.some(waiting) ? WAITING_MS : false),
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

// One more in a question's thread, on its lines.
export interface AskInThread {
  headSha: string;
  parentId: string;
}

// Asks, and shows the question at once, waiting for its answer.
export function useAskPr(key: string) {
  const qc = useQueryClient();

  return async (at: AskAt | AskInThread, question: string): Promise<void> => {
    const { question: asked } = (await ok(client.api.items[':id'].files.questions.$post({ param: itemParam(key), json: { ...at, question } }))) as {
      question: PrQuestion;
    };
    qc.setQueryData<PrQuestion[]>(prQuestionsKey(key), (old) => [...(old ?? []).filter((q) => q.id !== asked.id), asked]);
  };
}

// A thread of questions resolved (`on`), or open again: shown so at once.
export function useResolveThread(key: string) {
  const qc = useQueryClient();

  return async (rootId: string, on: boolean): Promise<void> => {
    const { resolvedBy } = (await ok(
      client.api.items[':id'].files.questions[':qid'].resolve.$post({ param: { ...itemParam(key), qid: rootId }, json: { resolved: on } }),
    )) as { resolvedBy: string | null };
    qc.setQueryData<PrQuestion[]>(prQuestionsKey(key), (old) => (old ?? []).map((q) => (q.id === rootId ? { ...q, resolvedBy } : q)));
  };
}

// A thread of questions gone, with every question in it.
export function useDeleteThread(key: string) {
  const qc = useQueryClient();

  return async (rootId: string): Promise<void> => {
    await ok(client.api.items[':id'].files.questions[':qid'].$delete({ param: { ...itemParam(key), qid: rootId } }));
    qc.setQueryData<PrQuestion[]>(prQuestionsKey(key), (old) => (old ?? []).filter((q) => q.id !== rootId && q.parentId !== rootId));
  };
}

// What a draft «Pregunta» does on a PR: it goes right away, to the
// companion, instead of waiting for the review (#898). Null elsewhere.
export interface Asking {
  ask: (at: Omit<AskAt, 'headSha'>, question: string) => Promise<boolean>;
  // Goes on in the thread of the question `parentId` (after its answer).
  reply: (parentId: string, question: string) => Promise<boolean>;
  // Makes the change ronin offered in its answer to that question.
  make: (questionId: string) => Promise<boolean>;
  // Resolves the thread that question opens, or opens it again.
  resolve: (rootId: string, on: boolean) => Promise<boolean>;
  // Deletes that thread, for everyone.
  remove: (rootId: string) => Promise<boolean>;
  // A «Cambio» goes right away too (part 6): ronin makes it in the PR's
  // workshop, without pushing it.
  change: (at: Omit<AskAt, 'headSha'>, request: string) => Promise<boolean>;
}

export const AskContext = createContext<Asking | null>(null);
