import type { Picked, StepQuestion } from '@ui/components/conversation/QuestionSteps.js';
import type { AskMessage } from './api.js';

export type AskQuestion = NonNullable<AskMessage['questions']>[number];

// A request's questions (#225) as steps, and what was picked as the API
// takes it: an answer by its place among the options, the other one in
// words. One left without an answer goes as unsure: the team decides it.

export const asSteps = (questions: AskQuestion[]): StepQuestion[] =>
  questions.map((q, i) => ({
    header: q.header ?? `Pregunta ${i + 1}`,
    text: q.text,
    why: q.help ?? null,
    options: (q.options ?? []).map((text) => ({ text })),
    many: q.kind === 'many',
    other: q.kind === 'text' || Boolean(q.other),
    ...(q.example ? { placeholder: `Por ejemplo: ${q.example}` } : {}),
  }));

type Answer = { id: string; unsure?: true; text?: string; choices?: number[]; other?: string };

export function payload(questions: AskQuestion[], picked: Picked): Answer[] {
  return questions.flatMap((q, i): Answer[] => {
    const texts = picked[i];
    if (!texts?.length) return q.optional ? [] : [{ id: q.id, unsure: true }];
    if (q.kind === 'text') return [{ id: q.id, text: texts[0]! }];

    const options = q.options ?? [];
    const other = texts.find((t) => !options.includes(t));

    return [{ id: q.id, choices: texts.map((t) => options.indexOf(t)).filter((c) => c >= 0), ...(other ? { other } : {}) }];
  });
}
