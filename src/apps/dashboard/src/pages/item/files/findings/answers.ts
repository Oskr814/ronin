import { useSyncExternalStore } from 'react';
import type { FindingAnswer } from '@domains/review/findings/types.js';
import type { Finding } from './model.js';

// The answer looked at (#1149, part 5): the marks Archivos shows are those
// of one answer of the chat, the last one unless the person clicks an
// earlier one, or one of its chips. Shared by the chat and Archivos, per PR.

export type { FindingAnswer };

export interface AnswerAt {
  conversation: string;
  n: number;
}

const chosen = new Map<string, AnswerAt>();
const listeners = new Set<() => void>();

export function lookAtAnswer(key: string, at: AnswerAt): void {
  const now = chosen.get(key);
  if (now?.conversation === at.conversation && now.n === at.n) return;

  chosen.set(key, at);
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);

  return () => listeners.delete(l);
};

export const useChosenAnswer = (key: string): AnswerAt | null => useSyncExternalStore(subscribe, () => chosen.get(key) ?? null);

// The one looked at among the PR's: the chosen one if it's there, else the last.
export function activeAnswer(answers: FindingAnswer[], picked: AnswerAt | null): FindingAnswer | null {
  return answers.find((a) => picked && a.conversation === picked.conversation && a.n === picked.n) ?? answers[0] ?? null;
}

export const isAnswer = (a: AnswerAt | null, conversation: string | null, n: number) => a !== null && a.conversation === conversation && a.n === n;

// What Archivos shows: every finding, and of the «covered» marks only the
// active answer's and those added to the chat or talked about.
export function shownFindings(all: Finding[], active: FindingAnswer | null): Finding[] {
  const lit = new Set(active?.ids ?? []);

  return all.filter((f) => f.kind !== 'covered' || f.talked || lit.has(f.id));
}
