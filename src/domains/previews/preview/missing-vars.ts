import { reservedVar } from '@domains/runtime/app.js';

// The environment variables a failed app says it lacks (#1162), from its
// error and its log: what the failure names, and the form asks for. Only
// what reads as a variable's name, next to words that say it's missing.

const NAME = '[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+';
const QUOTE = '[`\'"«»]?';

const SAYS = [
  // compose: «required variable X is missing a value»
  `required variable ${QUOTE}(${NAME})`,
  // «Missing required environment variable: X», «Environment variable not found: X.»
  `(?:missing|undefined|unset|required|invalid)[\\w ]{0,20}(?:env|environment)(?: ?var(?:iable)?s?)?[^\\S\\n]*(?:not found)?[:=]?[^\\S\\n]*${QUOTE}(${NAME})`,
  `(?:env|environment) ?var(?:iable)?s?[^\\S\\n]*(?:not found|missing|not set|required)?[:=]?[^\\S\\n]*${QUOTE}(${NAME})${QUOTE}[^\\S\\n]*(?:is |was |must be |not |$|\\.)`,
  // «X is required», «X must be set», «falta X»
  `(${NAME})${QUOTE}[^\\S\\n]*(?:environment variable |env var )?(?:is|was|are)?[^\\S\\n]*(?:not (?:set|defined|found|provided)|missing|required|undefined|must be (?:set|defined|provided))`,
  `falta (?:la variable )?${QUOTE}(${NAME})`,
  // zod, as t3-env and others print it: «X: [ 'Required' ]»
  `(${NAME})${QUOTE}:[^\\S\\n]*\\[[^\\S\\n]*['"](?:Required|Invalid input: expected \\w+, received undefined)`,
].map((source) => new RegExp(source, 'gim'));

// With the i flag a name could be any word: it's in capitals, as a variable's.
const AS_WRITTEN = new RegExp(`^${NAME}$`);

const MAX_MISSING = 10;

export function missingVars(text: string): string[] {
  const names = SAYS.flatMap((says) => [...text.matchAll(says)].map((match) => match[1]!)).filter((name) => AS_WRITTEN.test(name) && !reservedVar(name));

  return [...new Set(names)].slice(0, MAX_MISSING);
}
