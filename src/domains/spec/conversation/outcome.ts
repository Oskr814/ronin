import type { ReadAnswer } from '../types.js';

// How a turn of the spec's conversation ended, and what it changed.

// The first step of a check's answer (#931, before #1141): what told it
// apart from a turn's, for the messages of then.
export const CHECK_STEP = 'Buscó decisiones pendientes';

export type TurnOutcome = 'answered' | 'nothing' | 'quota' | 'failed';

// What an answer changed, for its commit's message.
export const changedOf = (answer: ReadAnswer) =>
  answer.changed
    .map((c) => c.section || c.file)
    .slice(0, 3)
    .join(', ');
