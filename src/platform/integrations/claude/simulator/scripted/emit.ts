import { randomUUID } from 'node:crypto';
import { init, result, says } from '../fixtures.js';

// What the scripted claude prints: the stream-json of `claude -p
// --output-format stream-json --verbose`, in the shapes of fixtures.ts. The
// session first, a message per step, and the result last.
export interface Emitter {
  step(text: string): void;
  finish(text: string, isError?: boolean): void;
}

export function startStream(write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Emitter {
  const sessionId = randomUUID();
  write(init(sessionId));

  return {
    step: (text) => write(says(text)),
    finish: (text, isError = false) => write(result({ text, sessionId, costUsd: 0, isError })),
  };
}
