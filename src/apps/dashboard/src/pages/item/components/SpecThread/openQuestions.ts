import type { SpecMessage } from '@apps/dashboard/src/lib/spec.js';

export type SpecQuestion = SpecMessage['questions'][number];

// Where the open questions of an answer are, for the pill that leads to them (#1219).
export const ASK_ID = 'spec-ask';

// What was picked for each question of an answer, by question, while the
// person goes from one to another (and elsewhere in the dashboard).
const picks = new Map<string, Record<number, string>>();

export const pickedOf = (key: string): Record<number, string> => picks.get(key) ?? {};
export function keepPicked(key: string, picked: Record<number, string>): void {
  if (Object.keys(picked).length) picks.set(key, picked);
  else picks.delete(key);
}

// The person's answer to several questions: one line per answered question, with its word.
export function answerText(questions: SpecQuestion[], picked: Record<number, string>): string {
  return questions
    .map((q, i) => (picked[i] ? `${q.header}: ${picked[i]}` : null))
    .filter(Boolean)
    .join('\n');
}

// The open questions of the conversation: those of ronin's last answer, while nobody wrote after it.
export function openQuestions(messages: SpecMessage[], last: number): SpecQuestion[] {
  const m = last >= 0 ? messages[last] : undefined;

  return m?.questions ?? [];
}
